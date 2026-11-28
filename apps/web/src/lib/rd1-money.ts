/** Decimal text conversion shared by all forms; empty is unknown, never zero. */
export function parseMoney(text:string):number|null {
 const value=text.trim().replace(/[,，¥￥\s]/g,'');
 if(!value)return null;
 const match=/^(\d+)(?:\.(\d{1,2}))?$/.exec(value);
 if(!match)throw new Error('金额须为非负数字，最多两位小数');
 const cents=BigInt(match[1])*100n+BigInt((match[2]??'').padEnd(2,'0'));
 if(cents>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('金额超出可保存范围');
 return Number(cents);
}
export function formatMoney(cents:number|null|undefined):string {
 return cents==null?'未记录':`¥${(cents/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
}
