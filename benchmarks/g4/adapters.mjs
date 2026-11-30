// Frozen source bodies are unchanged. API drivers are chosen after
// metadata-only selection from public signatures, without filtering cases.
const specs={
 'external-date-fns-0':['getWeekOfMonth','f(946684800000+i*86400000)'],
 'external-date-fns-1':['previousSaturday','f(946684800000+i*86400000).getTime()'],
 'external-date-fns-2':['getMilliseconds','f(946684800000+i*73)'],
 'external-date-fns-3':['endOfSecond','f(946684800000+i*73).getTime()'],
 'external-date-fns-4':['hoursToMinutes','f((i%97)-48)'],
 'external-date-fns-5':['secondsToHours','f((i%97)*739-36000)'],
 'external-date-fns-6':['isThisYear','f(946684800000+i*86400000)?1:0'],
 'external-date-fns-7':['isThisQuarter','f(946684800000+i*86400000)?1:0'],
 'external-umbrella-0':['mix','f(i%97,i%31,(i%11)/10)'],
 'external-umbrella-1':['factorial','f(i%12)'],
 'external-umbrella-2':['minError','f((x:number)=>x*x,(a:number,b:number)=>Math.abs(a-b),(i%97)/97,8,3)'],
 'external-umbrella-3':['polynomial','f((i%17)/10,[1,2,3,4])'],
 'external-umbrella-4':['primesUntil','', 'for(const p of f(10+i%97)){sum+=p;}'],
 'external-umbrella-5':['safeDiv','f(i%97,(i%13)-6)'],
 'external-umbrella-6':['absDiff','f(i%97,i%31)'],
 'external-umbrella-7':['PI','f*(i%17)'],
 'external-d3-array-0':['slice','f.call([i%11,2,3,4],1).length'],
 'external-d3-array-1':['default','f([i%11,2,3],(v:number)=>v>0)?1:0'],
 'external-d3-array-2':['default','f([i%11,2,3,4])[0]'],
 'external-d3-array-3':['default','f([i%11,2,3,4])'],
 'external-d3-array-4':['default','f([i%11,2,3,4])'],
 'external-d3-array-5':['default','f([i%11,2],[1,2,3,4])?1:0'],
 'external-d3-array-6':['default','f(i%97)'],
 'external-d3-array-7':['default','f([i%11,2,3,4])??0']
};
export function adapter(s,relative){
 const spec=specs[s.id];if(!spec)throw Error('missing source adapter '+s.id);
 const [name,expr,body]=spec;
 return {entry:name,source:'import '+(name==='default'?'f':'{'+name+' as f}')+' from '+JSON.stringify(relative)+';\nexport function run(n:number):number{let sum=0;for(let i=0;i<n;i++){'+(body||'sum+=('+expr+');')+'}return sum;}\n'};
}
