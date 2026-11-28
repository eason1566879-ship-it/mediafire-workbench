/** Thirty Shanghai calendar days, including the day on which the task is created. */
export function reviewWindow(now=new Date()){
 const windowEnd=new Date(now.getTime()+8*60*60*1000).toISOString().slice(0,10);
 return {windowStart:new Date(Date.parse(windowEnd+'T00:00:00Z')-29*86400000).toISOString().slice(0,10),windowEnd};
}
