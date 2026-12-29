import {Buffer} from 'node:buffer';
import {createCipheriv,randomBytes} from 'node:crypto';
import {keyFor,maxPart,nameOf} from './backup-format.mjs';

export async function writeEncrypted(bucket,secret,point,index,bytes){
  if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>maxPart)return false;
  const path=nameOf(point,index),iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',keyFor(secret,path),iv);
  cipher.setAAD(Buffer.from(path));
  const body=Buffer.concat([iv,cipher.update(bytes),cipher.final(),cipher.getAuthTag()]);
  const result=await bucket.put(path,body,{onlyIf:{etagDoesNotMatch:'*'},httpMetadata:{cacheControl:'private, no-store'}});
  return !!result&&result.size===body.length;
}
