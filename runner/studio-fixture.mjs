// Only launched by Playwright's isolated automation configuration. Not a runtime fallback.
import { createServer } from 'node:http';
const expectedToken='fixture-runtime-credential-not-a-secret';
const workspaces=new Map();
const assignments=new Set();
const preview='http://localhost:8802/preview';
const outside='https://not-approved.example.com/';
const model={id:'fixture/native-stack',label:'Modèle du runtime de recette',provider:'Recette Stage'};
const capabilities={runtime:'Runtime simulé · recette',models:[model],tools:[{id:'webfetch',state:'declared'},{id:'build_project',state:'declared'},{id:'MCP · playwright',state:'unavailable'}],canCreate:true};
const output=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
const read=async req=>{const list=[];for await (const part of req) list.push(part);return JSON.parse(Buffer.concat(list).toString());};
createServer(async(req,res)=>{
  try {
    const url=new URL(req.url,'http://fixture.invalid');
    if(url.pathname==='/preview') {
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
      return res.end('<!doctype html><html lang="fr"><title>Résultat du runtime de recette</title><h1>Rendu séparé</h1>');
    }
    if(url.pathname==='/ready') return output(res,200,{ok:true});
    if(url.pathname==='/__fixture/attach' && req.method==='POST' && req.headers.authorization===`Bearer ${expectedToken}`) {
      const {id}=await read(req);
      if(!/^[a-f0-9-]{36}$/.test(id)||workspaces.has(id)) return output(res,409,{});
      assignments.add(id); return output(res,200,{ok:true});
    }
    const owner=req.headers['x-hws-agent-scope'];
    if(req.headers.authorization!==`Bearer ${expectedToken}`||req.headers.cookie||req.headers.origin||typeof owner!=='string'||!/^[a-f0-9]{64}$/.test(owner)) return output(res,403,{});
    if(url.pathname==='/v1/capabilities') return output(res,200,capabilities);
    const match=/^\/v1\/workspaces\/([\w-]+)(?:\/(.+))?$/.exec(url.pathname);
    if(!match) return output(res,404,{});
    const [,id,action]=match;
    let row=workspaces.get(id);
    if(row&&row.owner!==owner) return output(res,404,{});
    if(!row && req.method==='GET' && !action && assignments.delete(id)) {
      row={owner,original:null,steps:[],permissions:[],acked:new Set(),preview,state:'idle'};
      workspaces.set(id,row);
    }
    if(req.method==='PUT'&&!action) {
      const input=await read(req);
      if(input.model!==model.id) return output(res,422,{});
      if(row && row.original!==JSON.stringify(input)) return output(res,409,{});
      if(!row) {
        row={owner,original:JSON.stringify(input),steps:[{type:'message',id:'initial',speaker:'user',text:input.prompt},{type:'tool',id:'native-read',tool:'write',state:'completed',title:'Résultat de la fixture'}],permissions:[],acked:new Set(),preview:input.name.includes('Refus')?outside:preview,state:'idle'};
        workspaces.set(id,row);
      }
      return output(res,200,{accepted:true});
    }
    if(!row) return output(res,404,{});
    if(req.method==='GET') {
      if(!action) return output(res,200,{state:row.state,steps:row.steps,model:model.id,permissions:row.permissions,preview:row.preview});
      if(action==='capabilities') return output(res,200,{...capabilities,canCreate:false});
      if(action==='tree') return output(res,200,{entries:url.searchParams.get('path')==='src'?[{path:'src/client.ts',type:'file'}]:[{path:'src',type:'directory'},{path:'package.json',type:'file'}],truncated:false});
      if(action==='file'&&url.searchParams.get('path')==='src/client.ts') return output(res,200,{path:'src/client.ts',text:'export const result = "créé par le runtime";\n',truncated:false});
    }
    if(req.method==='POST'&&action==='prompts') {
      const input=await read(req);
      if(input.model!==model.id) return output(res,422,{});
      if(!row.acked.has(input.requestId)) {
        row.steps.push({type:'message',id:input.requestId,speaker:'user',text:input.prompt});
        row.acked.add(input.requestId);
        row.steps.push({type:'tool',id:`read-${input.requestId}`,tool:'webfetch',state:'completed',title:'Lecture publique simulée'});
        row.state='running'; row.permissions=[{id:'per_fixture',tool:'build_project',scope:['Compilation de recette']}];
      }
      return output(res,202,{accepted:true});
    }
    if(req.method==='POST'&&action==='permissions/per_fixture') {
      const input=await read(req);
      row.permissions=[];
      row.steps.push({type:'message',id:'decision',speaker:'agent',text:input.decision==='once'?'Autorisation ponctuelle reçue.':'Autorisation refusée.'});
      return output(res,200,{accepted:true});
    }
    if(req.method==='POST'&&action==='abort') {row.state='idle';row.permissions=[];return output(res,200,{accepted:true});}
    return output(res,404,{});
  } catch { return output(res,422,{}); }
}).listen(8802,'127.0.0.1');
