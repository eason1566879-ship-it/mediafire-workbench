import type {Db} from '../db/connection.js';
import type {AiChatMessage} from '../domain/ai-workspace-contracts.js';
import type {LibraryRow} from '../domain/library-contracts.js';
import {taggingRequest} from './ai-chat-tagging.js';

type Creator={id:string;name:string};

// Old snapshots have no reference IDs in the rendered prose. Accept only a full
// delimited name from the very same saved result, and reject ambiguous identities.
export function mentionedInSnapshot(text:string,rows:LibraryRow[]):Creator[]{
 const names=new Map<string,Set<string>>();
 for(const row of rows){
  if(!row?.creatorId||!row.values)continue;
  for(const name of [row.values.nickname,row.values.displayName,row.values.name,row.values['original:达人昵称']]){
   if(typeof name!=='string'||!name.trim())continue;
   const ids=names.get(name)??new Set<string>();
   ids.add(row.creatorId);names.set(name,ids);
  }
 }
 const matches:{ids:Set<string>;name:string;offset:number}[]=[];
 const word=/[\p{L}\p{N}_]/u;
 for(const [name,ids] of names){
  let start=0;
  for(let at=text.indexOf(name,start);at>=0;at=text.indexOf(name,start)){
   start=at+name.length;
   if((at&&word.test(text[at-1]))||(start<text.length&&word.test(text[start])))continue;
   matches.push({ids,name,offset:at});
  }
 }
 const selected=new Map<string,Creator>();
 let end=0;
 for(const m of matches.sort((a,b)=>a.offset-b.offset||b.name.length-a.name.length)){
  if(m.offset<end)continue;
  if(m.ids.size!==1)return [];
  const id=[...m.ids][0];
  if(!selected.has(id))selected.set(id,{id,name:m.name});
  end=m.offset+m.name.length;
 }
 return [...selected.values()];
}

export function snapshotCreators(message:Pick<AiChatMessage,'text'|'result'|'discussedCreators'|'replyKind'|'plan'>):Creator[]{
 if(message.discussedCreators!==undefined)return message.discussedCreators;
 if(!Array.isArray(message.result?.items)||message.replyKind==='clarification'||message.plan?.action)return [];
 return mentionedInSnapshot(message.text,message.result.items);
}

export function previousList(db:Db,id:string,earlierList=false):Creator[]{
 const rows=db.prepare(`SELECT m.text,m.payload_json,u.text AS question FROM ai_chat_messages m
  LEFT JOIN ai_chat_messages u ON u.id=substr(m.id,7) AND u.conversation_id=m.conversation_id AND u.role='user'
  WHERE m.conversation_id=? AND m.role='assistant' ORDER BY m.rowid DESC`).iterate(id);
 for(const item of rows){
  const row=item as {text:string;payload_json:string;question:string|null};
  const message:AiChatMessage={...JSON.parse(row.payload_json),text:row.text};
  if(message.replyKind==='clarification'&&row.question&&taggingRequest(row.question,{}))continue;
  const people=snapshotCreators(message);
  if(people.length||!earlierList||message.replyKind!=='answer'||message.result||message.plan||message.localFacts||message.error||
    'analysisPlan' in message||'projectSheetPlan' in message)return people;
 }
 return [];
}
