import {test} from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import express from 'express';
import rateLimit from 'express-rate-limit';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import Resource from '../models/Resource.js';
import User from '../models/User.js';
import Subject from '../models/Subject.js';
import Bookmark from '../models/Bookmark.js';
import Collection from '../models/Collection.js';
import resourceRoutes from '../routes/resourceRoutes.js';
import bookmarkRoutes from '../routes/bookmarkRoutes.js';
import collectionRoutes from '../routes/collectionRoutes.js';
import {optionalAuth} from '../middleware/authMiddleware.js';
import {downloadResourceFile} from '../controllers/resourceController.js';
import {csrfProtection} from '../middleware/csrfMiddleware.js';
import {errorHandler} from '../middleware/errorMiddleware.js';
import {encryptCookieToken} from '../utils/cookieCrypto.js';
import {uploadDir,safeDeleteUpload} from '../middleware/uploadMiddleware.js';

// Only an explicitly supplied local fixture DB; never accept production config.
const uri=process.env.MODERATION_TEST_MONGODB_URI;
const fixtureUri=uri && /^mongodb:\/\/(?:127\.0\.0\.1|localhost):\d+\/lostlecture_moderation_fixture$/.test(uri);
test('real Mongo moderation integration and private file downloads',{skip:!fixtureUri},async t=>{
  process.env.JWT_SECRET='synthetic-test-signing-secret-only';
  delete process.env.GEMINI_API_KEY;
  delete process.env.CLOUDINARY_CLOUD_NAME;
  await mongoose.connect(uri,{serverSelectionTimeoutMS:5000});
  await mongoose.connection.dropDatabase();
  t.after(async()=>{await mongoose.connection.dropDatabase();await mongoose.disconnect();});
  const marker='synthetic-'+randomUUID();
  const owner=await User.create({name:'Synthetic Owner',email:'owner@example.invalid',passwordHash:'fixture-hash',department:'Science',semester:1,studentId:'private-id'});
  const stranger=await User.create({name:'Synthetic Stranger',email:'stranger@example.invalid',passwordHash:'fixture-hash',department:'Science',semester:1});
  const admin=await User.create({name:'Synthetic Admin',email:'admin@example.invalid',passwordHash:'fixture-hash',department:'Science',semester:1,role:'admin'});
  const subject=await Subject.create({name:'Synthetic subject',code:'TEST-01',semester:1});
  const actors={anonymous:null,owner,stranger,admin};
  const files=[];
  t.after(()=>files.forEach(file=>safeDeleteUpload(path.join(uploadDir,file))));
  const rows=[];
  for(const status of ['approved','pending','rejected']){
    const file=marker+'-'+status+'.txt';files.push(file);await fs.writeFile(path.join(uploadDir,file),'Synthetic proof '+status);
    rows.push(await Resource.create({title:marker+' '+status,subject:subject._id,semester:1,type:'Notes',resourceUrl:'/uploads/'+file,fileName:status+'.txt',uploadedBy:owner._id,status,
      upvotes:[stranger._id]}));
  }
  const orphan=marker+'-orphan.txt';files.push(orphan);await fs.writeFile(path.join(uploadDir,orphan),'Synthetic orphan');
  const collection=await Collection.create({title:'Synthetic collection',subject:subject._id,semester:1,resources:rows.map(x=>x._id),createdBy:owner._id});
  await Bookmark.create({user:stranger._id,resource:rows[1]._id}); // stale hidden bookmark
  const app=express();app.use(rateLimit({windowMs:60000,max:1000}));app.use(express.json());app.use(cookieParser());app.use(csrfProtection);
  app.use('/api/resources',resourceRoutes);app.use('/api/bookmarks',bookmarkRoutes);app.use('/api/collections',collectionRoutes);
  app.get('/uploads/:filename',optionalAuth,downloadResourceFile);app.use(errorHandler);
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port;
  const token=user=>jwt.sign({id:String(user._id)},process.env.JWT_SECRET,{expiresIn:'10m'});
  const call=(url,user,method='GET',body)=>fetch(base+url,{method,headers:{...(user?{Authorization:'Bearer '+token(user)}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  for(const [name,user] of Object.entries(actors)){
    const list=await call('/api/resources?allStatus=true',user);assert.equal(list.status,200);
    const listings=(await list.json()).data.resources;
    assert.equal(listings.length,name==='admin'?3:1);
    for(const row of rows){
      const permitted=row.status==='approved'||name==='owner'||name==='admin';
      const detail=await call('/api/resources/'+row._id,user);
      assert.equal(detail.status,permitted?200:404,name+' '+row.status+' detail');
      if(permitted){
        const data=(await detail.json()).data;
        assert(!('upvotes' in data));assert(!('filePublicId' in data));assert(!('email' in data.uploadedBy));assert(!('studentId' in data.uploadedBy));
      }
      for(const action of ['comments','ai-summary','ai-quiz','view']){
        const result=await call('/api/resources/'+row._id+'/'+action,user,action==='view'?'POST':'GET');
        assert.equal(result.status,permitted?200:404,name+' '+row.status+' '+action);
      }
      const download=await call('/api/resources/'+row._id+'/download',user);assert.equal(download.status,permitted?200:404,name+' '+row.status+' download');
      if(permitted){assert.match(download.headers.get('content-disposition'),/^attachment/);assert.equal(await download.text(),'Synthetic proof '+row.status);}
      if(user){
        const bookmark=await call('/api/bookmarks/'+row._id,user,'POST');assert.equal(bookmark.status,permitted?201:404);
        const vote=await call('/api/resources/'+row._id+'/vote',user,'POST');assert.equal(vote.status,permitted?200:404);
        const comment=await call('/api/resources/'+row._id+'/comments',user,'POST',{content:'Synthetic teaching comment'});
        assert.equal(comment.status,permitted?201:404);
      }
    }
    assert.equal((await call('/uploads/'+orphan,user)).status,404);
    if(user){
      const bookmarks=(await (await call('/api/bookmarks',user)).json()).data;
      assert.equal(bookmarks.length,name==='owner'||name==='admin'?3:1);
    }
  }
  const injected=await call('/api/resources/'+rows[0]._id+'/comments',stranger,'POST',{content:'Synthetic',parentComment:{$ne:null}});
  assert.equal(injected.status,400);
  const cookie=await fetch(base+rows[1].resourceUrl,{headers:{Cookie:'lostlecture_token='+encryptCookieToken(token(owner))}});
  assert.equal(cookie.status,200,'encrypted owner cookie should authorize direct download');
  const publicCollection=await call('/api/collections/'+collection._id,null);
  assert.equal((await publicCollection.json()).data.resources.length,1);
  const update=await call('/api/resources/'+rows[0]._id,owner,'PATCH',{description:'Updated by owner'});
  assert.equal(update.status,200);
  assert.equal((await Resource.findById(rows[0]._id)).status,'pending');
  assert.equal((await call(rows[0].resourceUrl,null)).status,404);
  const removed=await call('/api/resources/'+rows[2]._id,owner,'DELETE');
  assert.equal(removed.status,200);
  await assert.rejects(fs.access(path.join(uploadDir,files[2])));

  // Legacy Cloudinary uploads remain external and cannot be revoked by this app,
  // but no student/public response can disclose the bypass URL.
  const legacy=await Resource.create({title:'Legacy synthetic',subject:subject._id,semester:1,type:'PDF',
    resourceUrl:'https://res.cloudinary.com/synthetic/file.pdf',filePublicId:'legacy-id',uploadedBy:owner._id,status:'approved'});
  const legacyDetail=(await (await call('/api/resources/'+legacy._id,null)).json()).data;
  assert.equal(legacyDetail.resourceUrl,'');assert.equal(legacyDetail.downloadAvailable,false);
  assert.equal((await call('/api/resources/'+legacy._id+'/download',owner)).status,404);
  const legacyList=(await (await call('/api/resources?search=Legacy%20synthetic',null)).json()).data.resources[0];
  assert.equal(legacyList.resourceUrl,'');assert.equal(legacyList.downloadAvailable,false);
  // Real multipart validation and private storage; no actual Cloudinary or AI provider.
  async function upload(content,mime,filename) {
    const data=new FormData();data.set('title','Synthetic upload');data.set('subject',String(subject._id));data.set('semester','1');data.set('type','PDF');
    data.set('file',new Blob([content],{type:mime}),filename);
    return fetch(base+'/api/resources',{method:'POST',headers:{Authorization:'Bearer '+token(owner)},body:data});
  }
  const before=await Resource.countDocuments();
  assert.equal((await upload('not pdf','application/pdf','spoof.pdf')).status,400);
  assert.equal((await upload('%PDF-1.4\n','text/plain','spoof.pdf')).status,400);
  assert.equal(await Resource.countDocuments(),before);
  const uploaded=await upload('%PDF-1.4\nsynthetic fixture','application/pdf','fixture.pdf');
  assert.equal(uploaded.status,201);
  const saved=(await uploaded.json()).data;
  files.push(path.basename(saved.resourceUrl));
  assert.equal(saved.status,'pending');assert.equal((await call(saved.resourceUrl,null)).status,404);assert.equal((await call(saved.resourceUrl,owner)).status,200);
});
