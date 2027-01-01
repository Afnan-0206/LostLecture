import {test} from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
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
  const app=express();app.use((req,res,next)=>{req.user=actors[req.headers['x-actor']];next();});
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
