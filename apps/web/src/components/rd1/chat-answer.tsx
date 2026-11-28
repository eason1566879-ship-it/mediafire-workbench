import type {ReactNode} from 'react';

function inline(text:string):ReactNode[] {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g).map((part,i)=>{
    if(part.startsWith('`') && part.endsWith('`'))return <code key={i}>{part.slice(1,-1)}</code>;
    if(part.startsWith('**') && part.endsWith('**'))return <strong key={i}>{inline(part.slice(2,-2))}</strong>;
    if(part.startsWith('*') && part.endsWith('*'))return <em key={i}>{part.slice(1,-1)}</em>;
    const link=/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(part);
    return link?<a key={i} href={link[2]} target="_blank" rel="noopener noreferrer">{link[1]}</a>:part;
  });
}
const item=/^\s*(?:(\d+)[.)、]|[-*+])\s+(.+)$/;
const block=/^(?:\s*$|#{1,6}\s|```|>\s?|\s*(?:\d+[.)、]|[-*+])\s+)/;
const cells=(row:string)=>row.trim().replace(/^\||\|$/g,'').split('|').map(cell=>cell.trim());
function tableAt(lines:string[],i:number){
  return lines[i].includes('|') && !!lines[i+1]?.includes('|') && cells(lines[i+1]).every(cell=>/^:?-{3,}:?$/.test(cell));
}

export function ChatAnswer({text}:{text:string}) {
  const lines=text.replace(/\r\n?/g,'\n').split('\n'), blocks:ReactNode[]=[];
  for(let i=0;i<lines.length;){
    const start=i,line=lines[i++];
    if(!line.trim())continue;
    if(line.startsWith('```')){
      const code:string[]=[];
      while(i<lines.length&&!lines[i].startsWith('```'))code.push(lines[i++]);
      i++;blocks.push(<pre key={start}><code>{code.join('\n')}</code></pre>);continue;
    }
    if(/^#{1,6}\s/.test(line)){blocks.push(<h3 key={start}>{inline(line.replace(/^#{1,6}\s+/,''))}</h3>);continue;}
    if(line.startsWith('>')){blocks.push(<blockquote key={start}>{inline(line.replace(/^>\s?/,''))}</blockquote>);continue;}
    if(tableAt(lines,start)){
      const headers=cells(line),rows:string[][]=[]; i++;
      while(i<lines.length&&lines[i].includes('|'))rows.push(cells(lines[i++]));
      blocks.push(<div className="ad-table-scroll" key={start}><table><thead><tr>{headers.map((h,k)=><th key={k}>{inline(h)}</th>)}</tr></thead><tbody>{rows.map((row,k)=><tr key={k}>{row.map((v,j)=><td key={j}>{inline(v)}</td>)}</tr>)}</tbody></table></div>);continue;
    }
    const first=item.exec(line);
    if(first){
      const items=[<li key={start}>{inline(first[2])}</li>];
      while(i<lines.length){const next=item.exec(lines[i]);if(!next||!!next[1]!==!!first[1])break;items.push(<li key={i++}>{inline(next[2])}</li>);}
      blocks.push(first[1]?<ol key={start} start={Number(first[1])}>{items}</ol>:<ul key={start}>{items}</ul>);continue;
    }
    const paragraph=[line];
    while(i<lines.length&&!block.test(lines[i])&&!tableAt(lines,i))paragraph.push(lines[i++]);
    blocks.push(<p key={start}>{inline(paragraph.join('\n'))}</p>);
  }
  return <div className="ad-prose">{blocks}</div>;
}
