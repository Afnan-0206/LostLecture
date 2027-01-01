import {test} from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import Resource from '../models/Resource.js';
import Bookmark from '../models/Bookmark.js';
import Comment from '../models/Comment.js';
import { getResourceById, incrementViewCount } from '../controllers/resourceController.js';
import { getComments } from '../controllers/commentController.js';
import { addBookmark } from '../controllers/bookmarkController.js';
import { getAiSummary, getAiQuiz } from '../controllers/aiController.js';
import { visibilityFilter } from '../utils/resourceVisibility.js';
import {errorHandler} from '../middleware/errorMiddleware.js';

test('resource endpoint role matrix: hidden review state is never returned to a stranger', async t => {
  const id = () => new mongoose.Types.ObjectId();
  const owner = id(), other = id(), admin = id(), subject = id();
  const actors = {anonymous: null, owner: {_id:owner, role:'student'}, stranger:{_id:other,role:'student'}, admin:{_id:admin,role:'admin'}};
  const rows = ['approved','pending','rejected'].map(status => new Resource({_id:id(),title:'Synthetic document',subject,semester:1,type:'PDF',resourceUrl:'https://example.invalid',uploadedBy:owner,status,upvotes:[other],filePublicId:'internal-only'}));
  const matches=(row,q)=>Object.entries(q).every(([k,v])=>k==='$or'?v.some(clause=>matches(row,clause)):Array.isArray(row[k])?row[k].some(x=>String(x)===String(v)):String(row[k])===String(v));
  const query=(val)=>({populate(){return this;},sort(){return this;},select(){return this;},then(resolve,reject){return Promise.resolve(val).then(resolve,reject);}});
  t.mock.method(Resource,'findOne',q=>query(rows.find(row=>matches(row,q))??null));
  t.mock.method(Resource,'findOneAndUpdate',q=>query(rows.find(row=>matches(row,q))??null));
  t.mock.method(Bookmark,'findOne',()=>query({_id:id()}));
  t.mock.method(Comment,'find',()=>query([]));
  t.mock.method(Resource.prototype,'save',async function(){return this;});
  const prior=process.env.GEMINI_API_KEY;delete process.env.GEMINI_API_KEY;
  t.after(()=>{if(prior!==undefined)process.env.GEMINI_API_KEY=prior;});
  const app=express();app.use(rateLimit({windowMs:60000,max:1000}));app.use((req,res,next)=>{req.user=actors[req.headers['x-actor']];next();});
  app.get('/resource/:id',getResourceById);
  app.post('/resource/:id/view',incrementViewCount);
  app.get('/resource/:id/comments',getComments);
  app.get('/resource/:id/summary',getAiSummary);
  app.get('/resource/:id/quiz',getAiQuiz);
  app.post('/bookmark/:resourceId',addBookmark);
  app.use(errorHandler);
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port;
  for(const [actor,user] of Object.entries(actors)){
    for(const row of rows){
      const permitted=row.status==='approved'||actor==='owner'||actor==='admin';
      assert.equal(matches(row,visibilityFilter(user)),permitted);
      const detail=await fetch(base+'/resource/'+row._id, {headers:{'x-actor':actor}});
      assert.equal(detail.status,permitted?200:404, actor+' '+row.status);
      if(permitted){const data=(await detail.json()).data;assert(!('upvotes' in data));assert(!('filePublicId' in data));}
      for(const endpoint of ['comments','summary','quiz','view']){
        const response=await fetch(base+'/resource/'+row._id+'/'+endpoint,{method:endpoint==='view'?'POST':'GET',headers:{'x-actor':actor}});
        assert.equal(response.status,permitted?200:404,actor+' '+row.status+' '+endpoint);
      }
      if(user){const response=await fetch(base+'/bookmark/'+row._id,{method:'POST',headers:{'x-actor':actor}});assert.equal(response.status,permitted?200:404);}
    }
  }
});


test('private download handler verifies moderation, no-store attachment and denies orphan files', async t => {
  const { downloadResourceFile } = await import('../controllers/resourceController.js');
  const { uploadDir, safeDeleteUpload } = await import('../middleware/uploadMiddleware.js');
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const owner = new mongoose.Types.ObjectId(), stranger = new mongoose.Types.ObjectId();
  const actors = {owner:{_id:owner,role:'student'},stranger:{_id:stranger,role:'student'},admin:{_id:stranger,role:'admin'}};
  const filenames = ['approved','pending','rejected','orphan'].map(status=>({status,name:'synthetic-'+status+'-'+Date.now()+'.txt'}));
  for(const {name} of filenames){await fs.writeFile(path.join(uploadDir,name),'synthetic document');}
  t.after(()=>filenames.forEach(({name})=>safeDeleteUpload(path.join(uploadDir,name))));
  t.mock.method(Resource,'findOne',q=>{
    const row=filenames.find(x=>'/uploads/'+x.name===q.resourceUrl && x.status!=='orphan');
    const visible=row && (row.status==='approved'||(!q.status && (!q.$or||q.$or.some(x=>String(x.uploadedBy)===String(owner)))));
    return {select:async()=>visible?{fileName:'synthetic.txt'}:null};
  });
  const app=express();app.use(rateLimit({windowMs:60000,max:1000}));
  app.use((req,res,next)=>{req.user=actors[req.headers['x-actor']];next();});
  app.get('/uploads/:filename',downloadResourceFile);app.use(errorHandler);
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>server.close());
  for(const actor of ['anonymous','owner','stranger','admin']){
    for(const {status,name} of filenames){
      const permitted=status!=='orphan' && (status==='approved'||actor==='owner'||actor==='admin');
      const response=await fetch('http://127.0.0.1:'+server.address().port+'/uploads/'+name,{headers:{'x-actor':actor}});
      assert.equal(response.status,permitted?200:404,actor+' '+status);
      if(permitted){assert.equal(await response.text(),'synthetic document');assert.match(response.headers.get('content-disposition'),/^attachment/);assert.match(response.headers.get('cache-control'),/no-store/);}
    }
  }
});


test('private upload signature check rejects out-of-root metadata', async () => {
  const {processFileUpload}=await import('../middleware/uploadMiddleware.js');
  await assert.rejects(processFileUpload({path:'package.json',originalname:'example.txt'}, {privateStorage:true}), /Invalid upload location/);
});


test('legacy externally hosted file is quarantined without claiming third-party deletion',async()=>{
  const {publicResource}=await import('../utils/resourceVisibility.js');
  const legacy=publicResource({resourceUrl:'https://res.cloudinary.com/synthetic/file.pdf',filePublicId:'private-id',title:'Fixture'});
  assert.equal(legacy.resourceUrl,'');assert.equal(legacy.downloadAvailable,false);assert(!('filePublicId' in legacy));
  assert.equal(publicResource({resourceUrl:'https://example.invalid/reference'}).downloadAvailable,true);
});

test('production storage without a configured mounted directory refuses upload readiness',async()=>{
  const {execFileSync}=await import('node:child_process');
  const output=execFileSync(process.execPath,['--input-type=module','-e',
    "import { uploadStorageReady } from './middleware/uploadMiddleware.js'; console.log(uploadStorageReady())"],
    {env:{...process.env,NODE_ENV:'production',PRIVATE_UPLOAD_DIR:''},encoding:'utf8'});
  assert.equal(output.trim(),'false');
});


test('production private upload storage requires a real writable directory, not a symlink',async t=>{
  const {execFileSync}=await import('node:child_process');
  const fs=await import('node:fs/promises');
  const os=await import('node:os');
  const path=await import('node:path');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'lostlecture-fixture-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const mount=path.join(root,'real');await fs.mkdir(mount);
  const link=path.join(root,'link');await fs.symlink(mount,link);
  const check=directory=>execFileSync(process.execPath,['--input-type=module','-e',
    "import { uploadStorageReady } from './middleware/uploadMiddleware.js'; console.log(uploadStorageReady())"],
    {env:{...process.env,NODE_ENV:'production',PRIVATE_UPLOAD_DIR:directory},encoding:'utf8'}).trim();
  assert.equal(check(mount),'true');assert.equal(check(link),'false');
  assert.equal(check(path.join(root,'missing')),'false');
});
