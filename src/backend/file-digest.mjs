import {createHash} from "node:crypto";

// The caller validates the open file and rechecks its identity after reading.
// Fill each block even on short reads so the header always sees the same prefix.
export async function digestBlocks(fd,size,{copy,checkHeader,changed="资料已变化"}={}) {
  const block=Buffer.allocUnsafe(Math.min(size,256*1024));
  const hash=createHash("sha256");
  for(let offset=0;offset<size;) {
    const length=Math.min(block.length,size-offset);
    for(let used=0;used<length;) {
      const {bytesRead}=await fd.read(block,used,length-used,offset+used);
      if(!bytesRead) throw Error(changed);
      used+=bytesRead;
    }
    const chunk=block.subarray(0,length);
    if(!offset) checkHeader?.(chunk);
    hash.update(chunk);
    if(copy) await copy.writeFile(chunk);
    offset+=length;
  }
  return hash.digest("hex");
}
