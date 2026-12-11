#!/usr/bin/env python3
"""Measure HTTP reachability, never semantic correctness. No third-party packages."""
import argparse, concurrent.futures, datetime, hashlib, ipaddress, json, re, subprocess, tempfile, threading, time
from collections import Counter
from pathlib import Path
from urllib import parse
ROOT=Path(__file__).resolve().parent.parent
UA='AI-Atlas-Link-Checker/1.1 (reference availability audit)'
CHALLENGES=('verify you are human','checking your browser','just a moment...','enable javascript and cookies to continue')

class UnsafeDestination(ValueError):
    pass


def public_address(value):
    address = ipaddress.ip_address(value)
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
        address = address.ipv4_mapped
    return (address.is_global and not address.is_multicast and not address.is_reserved
            and not address.is_loopback and not address.is_link_local
            and getattr(address, 'scope_id', None) is None
            and (address.version == 4 or address in ipaddress.ip_network('2000::/3'))
            and (address.version == 4 or address not in ipaddress.ip_network('2002::/16')))


def permitted_url(url):
    try:
        parsed = parse.urlsplit(url)
        host = parsed.hostname or ''
        return (re.match(r'https://[a-z0-9.-]+(?::443)?(?:[/?#]|$)', url, re.I)
                and not re.search(r'[\s\\]', url) and parsed.port in (443, None)
                and not parsed.username and not parsed.password
                and re.fullmatch(r'(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}', host)
                and not host.endswith(('.local', '.localhost', '.internal', '.test', '.invalid'))
                and not host.rsplit('.', 1)[-1].isdigit())
    except ValueError:
        return False


def resolve_public(host, timeout):
    rows = subprocess.run(['getent', 'ahosts', host], capture_output=True, check=True,
                          text=True, timeout=timeout).stdout.splitlines()
    addresses = sorted({row.split()[0] for row in rows if row.strip()})
    if not addresses:
        raise OSError('No DNS addresses')
    if any(not public_address(address) for address in addresses):
        raise UnsafeDestination('DNS returned a non-public address')
    return addresses[0]


def request_once(url, method, deadline):
    if not permitted_url(url):
        raise UnsafeDestination('Destination is not a permitted HTTPS reference')
    host = parse.urlsplit(url).hostname
    address = resolve_public(host, max(.01, deadline - time.monotonic()))
    if ':' in address:
        address = '[' + address + ']'
    budget = deadline - time.monotonic()
    if budget <= 0:
        raise TimeoutError('Request deadline reached')
    with tempfile.TemporaryDirectory() as name:
        headers, body = Path(name)/'headers', Path(name)/'body'
        cmd = ['curl', '-q', '--silent', '--show-error', '--noproxy', '*',
               '--proto', '=https', '--max-time', str(budget), '--max-filesize', '65536',
               '--resolve', f'{host}:443:{address}', '--user-agent', UA,
               '--dump-header', str(headers), '--output', str(body),
               '--write-out', '%{http_code}', '--globoff', '--',
               url]
        cmd[2:2] = ['--head'] if method == 'HEAD' else ['--range', '0-65535']
        response = subprocess.run(cmd, capture_output=True, timeout=budget + .5)
        if response.returncode not in (0, 63):
            raise OSError(f'HTTPS transport failed (curl {response.returncode})')
        status = int(response.stdout)
        header_text = headers.read_text(encoding='iso-8859-1')
        header_block = [block for block in header_text.split('\n\n') if block.strip()][-1]
        fields = dict((key.lower(), value.strip()) for key, value in
                      (line.split(':', 1) for line in header_block.splitlines()[1:] if ':' in line))
        content_type = fields.get('content-type', '')
        text = ''
        if method == 'GET' and ('html' in content_type or 'text/' in content_type) and body.exists():
            text = body.read_bytes()[:65536].decode('utf-8', errors='replace')
        # If a 2xx HTML response could not be sampled, availability remains unresolved.
        if response.returncode == 63 and status < 300 and method == 'GET' and 'html' in content_type and not text:
            raise OSError('HTML body exceeds measurement limit')
        return status, content_type, fields.get('location'), text


def now():return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds')
def classify(status,body='',network_error=None):
 if network_error:return 'network_error'
 if status in (404,410):return 'not_found'
 if status==429:return 'rate_limited'
 if status in (401,403) or any(s in body.lower() for s in CHALLENGES):return 'access_restricted'
 if status is not None and 200<=status<300:return 'reachable'
 return 'http_error'
def collect():
 refs=set()
 for p in sorted((ROOT/'content').glob('enrichment-*.json')):
  for t in json.loads(p.read_text()):refs.update(r['url'] for r in t['refs'])
 learning=json.loads((ROOT/'content/learning.json').read_text())
 for f in learning['frontiers']:refs.update(r['url'] for r in f['refs'])
 history=json.loads((ROOT/'content/history-base.json').read_text())
 for n in history['nodes']:refs.update(history['sources'][k] for k in n['refs'])
 return sorted(refs)
def fingerprint(urls):return hashlib.sha256('\n'.join(sorted(urls)).encode()).hexdigest()

def probe(url,method,timeout):
 start=time.monotonic();record={'method':method,'checked_at':now(),'http_status':None,'final_url':url}
 try:
  deadline=start+timeout
  for hop in range(5):
   status, content_type, redirect, text = request_once(url, method, deadline)
   if status not in (301, 302, 303, 307, 308) or not redirect:
    break
   if hop == 4:
    raise UnsafeDestination('Redirect limit exceeded')
   url = parse.urljoin(url, redirect)
   record['final_url'] = url
  record.update(http_status=status, content_type=content_type, state=classify(status,text))
 except UnsafeDestination as e:
  record.update(state='security_rejected',error=str(e))
 except (OSError, ValueError, subprocess.SubprocessError) as e:
  record.update(state='network_error',error=f'{type(e).__name__}: request could not be completed')
 record['elapsed_ms']=round((time.monotonic()-start)*1000)
 return record

def check_one(url,timeout,delay,locks):
 parsed=parse.urlsplit(url)
 host=parsed.hostname or ''
 if not permitted_url(url):
  return {'url':url,'checked_at':now(),'state':'security_rejected','http_status':None,'final_url':url,'reason':'Not a permitted public HTTPS reference','attempts':[]}
 with locks[host]:
  head=probe(url,'HEAD',timeout);attempts=[head]
  # A successful HEAD is insufficient to detect a 200-status challenge page.
  # GET also handles servers that reject HEAD. Avoid a second request after rate limiting.
  if head['state'] not in ('rate_limited','network_error','security_rejected'):
   time.sleep(delay);attempts.append(probe(url,'GET',timeout))
  result=attempts[-1];time.sleep(delay)
 return {'url':url,'checked_at':result['checked_at'],'state':result['state'],'http_status':result['http_status'],'final_url':result['final_url'],'attempts':attempts}

def run():
 p=argparse.ArgumentParser(description=__doc__)
 p.add_argument('--timeout',type=float,default=12);p.add_argument('--workers',type=int,default=4);p.add_argument('--delay',type=float,default=.3)
 p.add_argument('--strict',action='store_true',help='Exit nonzero unless every URL is reachable; ordinary runs also fail on confirmed 404/410.')
 p.add_argument('--output',type=Path,default=ROOT/'content/link-checks.json')
 p.add_argument('--incremental',action='store_true',help='Reuse observations up to 30 days old')
 a=p.parse_args();urls=collect();start=now();locks={parse.urlsplit(u).hostname:threading.Lock() for u in urls}
 previous = ROOT/'content/link-checks.json'
 cutoff = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=30)).isoformat()
 reusable = {}
 if a.incremental and previous.exists():
  cached = json.loads(previous.read_text())
  if cached['schema_version'] == 2:
   reusable = {r['url']:r for r in cached['results'] if r['checked_at'] >= cutoff
               and r['state'] in ('reachable','access_restricted')}
 results=[reusable[url] for url in urls if url in reusable]
 refreshed=[url for url in urls if url not in reusable]
 if a.incremental and not refreshed:
  if a.output != previous:
   a.output.write_bytes(previous.read_bytes())
  print(json.dumps({'refreshed':0,'counts':cached['counts']}))
  return
 # One queue per host avoids workers waiting on a busy host while other hosts starve.
 groups={host:[u for u in refreshed if parse.urlsplit(u).hostname==host] for host in locks}
 def host_checks(group):return [check_one(u,a.timeout,a.delay,locks) for u in group]
 with concurrent.futures.ThreadPoolExecutor(max_workers=max(1,min(a.workers,8))) as pool:
  tasks={pool.submit(host_checks,group):host for host,group in groups.items() if group}
  for future in concurrent.futures.as_completed(tasks):
   results.extend(future.result())
   print(f'Checked {len(results)}/{len(urls)} references',flush=True)
 results.sort(key=lambda r:r['url']);counts=dict(sorted(Counter(r['state'] for r in results).items()))
 output={'schema_version':2,'refreshed_urls':refreshed,'started_at':start,'finished_at':now(),'checker_version':'2.0.0','scope':'Automated HTTP reachability. Status 2xx does not verify title, authorship, content, relevance, accessibility or scientific correctness. Access restrictions and network failures are unresolved, not broken-link findings.','reference_set_sha256':fingerprint(urls),'request_policy':{'head_then_get':True,'bounded_html_bytes':65536,'timeout_seconds':a.timeout,'workers':a.workers,'per_host_serial':True},'counts':counts,'results':results}
 a.output.parent.mkdir(parents=True,exist_ok=True);temp=a.output.with_suffix('.tmp');temp.write_text(json.dumps(output,indent=2)+'\n');temp.replace(a.output)
 print(json.dumps({'output':str(a.output),'total':len(urls),'counts':counts}))
 raise SystemExit(1 if counts.get('not_found',0) or counts.get('security_rejected',0) or (a.strict and counts.get('reachable',0)!=len(urls)) else 0)
if __name__=='__main__':run()
