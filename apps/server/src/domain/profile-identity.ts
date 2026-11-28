import {err} from './errors.js';
import type {Platform} from './rd1-contracts.js';
/** Only documented full profile paths establish identity. Query parameters remain on the stored URL. */
export function normalizeProfile(value:string|null|undefined):{url:string|null;platform?:Platform;namespace?:string;id?:string}{
 if(!value?.trim())return {url:null};let url:URL;try{url=new URL(value.trim());}catch{throw err.validation('主页链接格式不正确');}
 if(!['http:','https:'].includes(url.protocol))throw err.validation('主页仅支持HTTP/HTTPS链接');url.hash='';
 const host=url.hostname.toLowerCase(),xhs=/^\/user\/profile\/([^/]+)\/?$/.exec(url.pathname),dy=/^\/user\/([^/]+)\/?$/.exec(url.pathname);
 if((host==='xiaohongshu.com'||host.endsWith('.xiaohongshu.com'))&&xhs)return {url:url.toString(),platform:'xiaohongshu',namespace:'user_id',id:xhs[1]};
 if((host==='douyin.com'||host.endsWith('.douyin.com'))&&dy)return {url:url.toString(),platform:'douyin',namespace:'sec_uid',id:dy[1]};
 return {url:url.toString()};
}
