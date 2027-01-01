"""Synthetic browser regression. Uses built assets and intercepts every network request."""
from playwright.sync_api import sync_playwright
from functools import partial
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from pathlib import Path
import os,threading

class SPAHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith('/resources/'):
            self.path='/index.html'
        super().do_GET()

server=ThreadingHTTPServer(('127.0.0.1',0),partial(SPAHandler,directory=str(Path.cwd()/'dist')))
threading.Thread(target=server.serve_forever,daemon=True).start()
base='http://127.0.0.1:'+str(server.server_port)
downloads=[]; forbidden=[]
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH') or None,headless=True,args=['--no-sandbox','--disable-dev-shm-usage'])
    context=browser.new_context(viewport={'width':1280,'height':900},accept_downloads=True)
    context.add_init_script("localStorage.setItem('lostlecture_token','synthetic-test-token');localStorage.setItem('lostlecture_user',JSON.stringify({_id:'fixture',name:'Synthetic User',role:'student',email:'fixture@example.invalid',department:'Test',semester:1}));")
    page=context.new_page()
    def route(request):
        url=request.request.url
        if '/api/auth/me' in url:
            request.fulfill(status=200,json={'success':True,'data':{'_id':'fixture','name':'Synthetic User','role':'student','email':'fixture@example.invalid','department':'Test','semester':1}});return
        if '/api/resources/' in url:
            resource_id=url.split('/api/resources/')[1].split('/')[0]
            if url.endswith('/download'):
                assert request.request.headers.get('authorization')=='Bearer synthetic-test-token'
                downloads.append(resource_id)
                request.fulfill(status=200,body=b'synthetic document',headers={'Content-Type':'application/pdf'})
            elif url.endswith('/comments'):
                request.fulfill(status=200,json={'success':True,'data':[]})
            elif '/view' in url:
                request.fulfill(status=200,json={'success':True,'data':{'views':1}})
            else:
                fixture={'_id':resource_id,'title':'Synthetic private document' if resource_id=='local' else 'Synthetic legacy document',
                  'description':'Synthetic fixture','subject':{'name':'Fixture','code':'TEST'},'semester':1,'type':'PDF',
                  'resourceUrl':'/uploads/synthetic.pdf' if resource_id=='local' else '',
                  'fileName':'synthetic.pdf','downloadAvailable':resource_id=='local',
                  'downloadMessage':'This legacy file requires a private storage migration before it can be opened.',
                  'status':'approved','verificationStatus':'verified','views':1,'upvoteCount':0,'tags':[],
                  'createdAt':'2027-01-01T00:00:00Z','uploadedBy':{'name':'Synthetic author'}}
                request.fulfill(status=200,json={'success':True,'data':fixture})
            return
        if '/api/' in url:
            request.fulfill(status=200,json={'success':True,'data':{}});return
        if url.startswith(base):
            request.continue_();return
        forbidden.append(url);request.abort()
    page.route('**/*',route)
    page.goto(base+'/resources/local',wait_until='domcontentloaded')
    page.get_by_text('Private files are never sent to a third-party document viewer.',exact=False).wait_for(timeout=15000)
    with page.expect_download() as info:
        page.get_by_role('button',name='Download',exact=False).first.click()
    assert info.value.suggested_filename=='synthetic.pdf'
    assert downloads==['local']
    assert page.locator('iframe').count()==0
    page.goto(base+'/resources/legacy',wait_until='domcontentloaded')
    page.get_by_text('This legacy file requires a private storage migration before it can be opened.',exact=True).wait_for()
    assert page.get_by_role('button',name='Unavailable',exact=False).first.is_disabled()
    assert page.locator('iframe').count()==0
    assert downloads==['local']
    assert not any('docs.google' in url or 'cloudinary' in url for url in forbidden)
    print('PASS: authenticated attachment download, legacy unavailable, no automatic third-party viewer')
    browser.close()
server.shutdown()
