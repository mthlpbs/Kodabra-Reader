// Keep the visible spread first, then five pages in the direction of travel.
export function translationWindow(first,count,direction=1,shown=1){
  const pages=[];
  for(let i=first;i<first+shown&&i<count;i++)pages.push(i);
  const edge=direction<0?first:first+shown-1;
  for(let n=1;n<=5;n++){
    const i=edge+n*direction;
    if(i<0||i>=count)break;
    pages.push(i);
  }
  return pages;
}

export function readingQueue(){
  let previous,direction=1;
  return (first,count,shown=1)=>{
    if(previous!==undefined&&first!==previous)direction=Math.sign(first-previous);
    previous=first;
    return translationWindow(first,count,direction,shown);
  };
}
