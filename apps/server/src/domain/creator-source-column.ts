// These two original: keys predate the account view and represent all of a creator's historical observations.
export function creatorSourceKey(header:string) {
  return (header==='达人类型'||header==='后台链接'?'accountOriginal:':'original:')+header;
}

export function creatorProfileHeader(header:string) {
  return /^(?:达人昵称|达人名称|达人姓名|博主昵称|博主名称|昵称|账号昵称|小红书昵称|抖音昵称|达人类型|达人分类|合作平台|提报平台|平台|账号平台|主页链接|达人主页|粉丝(?:数|量)?(?:\((?:w|万|人)\))?)$/i.test(header.normalize('NFKC').replace(/\s+/g,''));
}
