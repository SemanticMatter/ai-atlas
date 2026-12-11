import importlib.util, subprocess, unittest
from unittest.mock import patch
from pathlib import Path
spec=importlib.util.spec_from_file_location('checker',Path(__file__).parents[1]/'scripts/check-links.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class StatusMeaning(unittest.TestCase):
 def test_success_is_only_reachability(self):self.assertEqual(m.classify(200,'<title>A paper</title>'),'reachable')
 def test_challenge_is_not_success(self):self.assertEqual(m.classify(200,'<title>Just a moment...</title>'),'access_restricted')
 def test_not_found_is_distinct(self):self.assertEqual(m.classify(404),'not_found')
 def test_restricted_not_missing(self):self.assertEqual(m.classify(403),'access_restricted')
 def test_rate_limit_not_missing(self):self.assertEqual(m.classify(429),'rate_limited')
 def test_timeout_not_missing(self):self.assertEqual(m.classify(None,network_error='timeout'),'network_error')
 def test_fingerprint_is_order_independent(self):self.assertEqual(m.fingerprint(['b','a']),m.fingerprint(['a','b']))
 def test_captcha_research_is_not_a_challenge(self):self.assertEqual(m.classify(200,'<title>A study of CAPTCHA recognition</title>'),'reachable')
 def test_local_or_insecure_targets_rejected(self):
  for u in ['http://example.org','https://localhost/x','https://127.0.0.1/','https://[::1]/','https://user:pass@example.org']:
   self.assertFalse(m.permitted_url(u))
 def test_redirect_target_guard(self):
  with patch.object(m,'resolve_public',return_value='93.184.216.34') as resolve:
   with patch.object(m.subprocess,'run') as run:
    def redirect(cmd, **kwargs):
     Path(cmd[cmd.index('--dump-header')+1]).write_text('HTTP/1.1 302 Found\nLocation: http://localhost/\n\n')
     return subprocess.CompletedProcess(cmd,0,b'302',b'')
    run.side_effect=redirect
    self.assertEqual(m.probe('https://publisher.org/','HEAD',1)['state'],'security_rejected')
    self.assertEqual(run.call_count,1)
    args=run.call_args.args[0]
    self.assertIn('publisher.org:443:93.184.216.34',args)
    self.assertEqual(args[args.index('--noproxy')+1],'*')
    self.assertEqual(resolve.call_count,1)
 def test_public_resolution_rejects_mixed_and_mapped_private_addresses(self):
  for addr in ('127.0.0.1','::ffff:127.0.0.1','169.254.169.254','ff02::1','2001:db8::1'):
   with self.subTest(addr=addr), patch.object(m.subprocess,'run',return_value=subprocess.CompletedProcess(
       [],0,'93.184.216.34 STREAM host\n'+addr+' STREAM host\n','')):
    with self.assertRaises(m.UnsafeDestination):
     m.resolve_public('publisher.org',1)
 def test_get_confirms_missing_before_failing(self):
  def response(url, method, timeout):
   return {'method': method, 'checked_at':m.now(), 'state':'not_found' if method=='GET' else 'access_restricted',
           'http_status':404 if method=='GET' else 403,'final_url':url}
  with patch.object(m,'probe',side_effect=response):
   import threading
   result=m.check_one('https://publisher.org/',1,0,{'publisher.org':threading.Lock()})
   self.assertEqual(result['state'],'not_found')
   self.assertEqual(len(result['attempts']),2)
if __name__=='__main__':unittest.main()
