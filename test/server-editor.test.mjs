import { test } from "node:test";
import assert from "node:assert/strict";
import { validateServerField, getServerSettings, setServerSetting,
  resetServerSettings, recordIssuance, getIssuance } from "../lib/admin.js";
import { handleUpdate, handleAdmin, serverEditorMessage } from "../lib/bot.js";
import { buildHiddifyMasqueConfig } from "../lib/usque.js";

function fake() {
  const kv=new Map(),hashes=new Map(),sets=new Map(),zsets=new Map(),tg=[];
  const fetchImpl=async(url,opts)=>{
    if(String(url).includes("api.telegram.org")){
      tg.push({method:String(url).split("/").pop(),body:JSON.parse(opts.body)});
      return {ok:true,json:async()=>({ok:true})};
    }
    const cmds=JSON.parse(opts.body);
    const out=cmds.map(([op,...a])=>{let result=null;
      if(op==="SET"){kv.set(a[0],a[1]);result="OK";}
      else if(op==="GET")result=kv.get(a[0])??null;
      else if(op==="DEL")result=kv.delete(a[0])||hashes.delete(a[0])||sets.delete(a[0])?1:0;
      else if(op==="HSET"){if(!hashes.has(a[0]))hashes.set(a[0],{});hashes.get(a[0])[a[1]]=a[2];result=1;}
      else if(op==="HGETALL")result=Object.entries(hashes.get(a[0])||{}).flatMap(([k,v])=>[k,String(v)]);
      else if(op==="HINCRBY"){if(!hashes.has(a[0]))hashes.set(a[0],{});const h=hashes.get(a[0]);h[a[1]]=(h[a[1]]||0)+Number(a[2]);result=h[a[1]];}
      else if(op==="ZADD"){if(!zsets.has(a[0]))zsets.set(a[0],new Map());zsets.get(a[0]).set(a[2],a[1]);result=1;}
      else if(op==="ZREVRANGE")result=[...(zsets.get(a[0])||new Map())].sort((x,y)=>y[1]-x[1]).map(([m])=>m);
      else if(op==="ZRANGE"||op==="ZRANGEBYSCORE")result=[];
      else if(op==="ZCOUNT")result=0;
      else if(op==="SISMEMBER")result=0;
      else if(op==="SCARD")result=0;
      else if(op==="INCR"){const n=(Number(kv.get(a[0]))||0)+1;kv.set(a[0],String(n));result=n;}
      return {result};});
    return {ok:true,json:async()=>out};
  };
  return {fetchImpl,kv,tg};
}
const env={ADMIN_IDS:"111",BOT_TOKEN:"t",UPSTASH_REDIS_REST_URL:"https://r.example",UPSTASH_REDIS_REST_TOKEN:"x"};
const cb=(data)=>({callback_query:{id:"q1",data,from:{id:111},
  message:{message_id:42,chat:{id:9,type:"private"}}}});
const msg=(text)=>({message:{text,from:{id:111},chat:{id:9,type:"private"}}});

test("validation strict",()=>{
  assert.equal(validateServerField("customEndpoint","162.159.198.1:443").ok,true);
  assert.equal(validateServerField("customEndpoint","bad host:99999").ok,false);
  assert.equal(validateServerField("customEndpoint","evil.com:0").ok,false);
  assert.equal(validateServerField("mtu","1400").ok,false); // WG field removed
  assert.equal(validateServerField("endpointMode","freeport").ok,false);
  assert.equal(validateServerField("endpointMode","custom").ok,true);
  assert.equal(validateServerField("portOverride","off").value,null);
  assert.equal(validateServerField("vhttp","h3").ok,true);
  assert.equal(validateServerField("vhttp","h9").ok,false);
});

test("settings apply to hiddify, reset restores",async()=>{
  const {fetchImpl}=fake();
  await setServerSetting(env,"scanner","off",fetchImpl);
  await setServerSetting(env,"vhttp","h2",fetchImpl);
  const sv=await getServerSettings(env,fetchImpl);
  const hid=buildHiddifyMasqueConfig({private_key:"k",endpoint_public_key:"p",
    ipv4:"172.16.0.2",ipv6:"2606:4700:110::2",endpoint_v4:"162.159.198.1",
    endpoint_v6:"2606:4700:103::",endpoint_h2_v4:"162.159.198.2",endpoint_h2_v6:"",id:"i"},
    "MYWG01AA",sv);
  assert.match(hid,/"vhttp": "h2"/); assert.match(hid,/"enabled": false/);
  await resetServerSettings(env,fetchImpl);
  assert.equal((await getServerSettings(env,fetchImpl)).vhttp,"auto");
});

test("interactive: callback edits in place + toast, no new message",async()=>{
  const {fetchImpl,tg}=fake();
  await handleUpdate(cb("more"),env,fetchImpl);
  assert.ok(tg.some(c=>c.method==="answerCallbackQuery"));
  assert.ok(tg.some(c=>c.method==="editMessageText"&&c.body.message_id===42));
  assert.ok(!tg.some(c=>c.method==="sendMessage"));
  tg.length=0;
  await handleUpdate(cb("adm:server"),env,fetchImpl);
  const edit=tg.find(c=>c.method==="editMessageText");
  assert.match(edit.body.text,/Server editor/);
  assert.ok(edit.body.reply_markup.inline_keyboard.flat()
    .some(b=>b.callback_data==="adm:srv:edit:customEndpoint"));
});

test("editor text-input flow: prompt, invalid retry, save, cancel",async()=>{
  const {fetchImpl,tg}=fake();
  await handleUpdate(cb("adm:srv:edit:portOverride"),env,fetchImpl);
  assert.match(tg.at(-1).body.text,/Send the new value/);
  await handleUpdate(msg("99999"),env,fetchImpl);
  assert.match(tg.at(-1).body.text,/Invalid value/);
  await handleUpdate(msg("8443"),env,fetchImpl);
  assert.match(tg.at(-1).body.text,/Saved/);
  assert.equal((await getServerSettings(env,fetchImpl)).portOverride,8443);
  await handleUpdate(cb("adm:srv:edit:customEndpoint"),env,fetchImpl);
  await handleUpdate(msg("/cancel"),env,fetchImpl);
  assert.match(tg.at(-1).body.text,/cancelled/);
  assert.equal((await getServerSettings(env,fetchImpl)).customEndpoint,"162.159.198.1:443");
});

test("per-key endpoint edit updates registry only",async()=>{
  const {fetchImpl,tg}=fake();
  const id=await recordIssuance(env,{type:"cfwg",userId:111,endpoint:"162.159.198.1:443"},fetchImpl);
  await handleAdmin({chatId:9,userId:111},env,fetchImpl,`adm:editend:${id}`,{messageId:42});
  assert.match(tg.at(-1).body.text,/Registry only/);
  await handleUpdate(msg("162.159.198.5:8443"),env,fetchImpl);
  assert.equal((await getIssuance(env,id,fetchImpl)).endpoint,"162.159.198.5:8443");
});

test("editor view max 2 buttons/row",()=>{
  const m=serverEditorMessage({endpointMode:"fixed",customEndpoint:"162.159.198.1:443",
    portOverride:null,scanner:true,vhttp:"auto"});
  assert.ok(!/Freeport|Phone|Scan edges|DNS|MTU|Keepalive|AllowedIPs/.test(m.text+JSON.stringify(m.reply_markup)));
  assert.ok(m.reply_markup.inline_keyboard.every(r=>r.length<=2));
});
