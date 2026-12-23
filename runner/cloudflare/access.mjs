import {createRemoteJWKSet,jwtVerify} from 'jose';
import {z} from 'zod';

// The issuer and key source are pinned to the staging account, never read from a request.
const issuer='https://centraglobal.cloudflareaccess.com';
const keys=createRemoteJWKSet(new URL('/cdn-cgi/access/certs',issuer),{timeoutDuration:2500});
const user=z.object({type:z.literal('app'),sub:z.string().min(1).max(256),email:z.email().max(254)});

export async function accessUser(request,audience,resolveKey=keys){
  const assertion=request.headers.get('Cf-Access-Jwt-Assertion');
  if(typeof audience!=='string'||!/^[a-f0-9]{64}$/.test(audience)||!assertion||assertion.length>8192)return null;
  try{
    const {payload}=await jwtVerify(assertion,resolveKey,{
      issuer,audience,algorithms:['RS256'],requiredClaims:['exp','iat','sub','email'],
    });
    return user.parse(payload);
  }catch{return null;}
}

export const denied=()=>new Response(null,{status:403,headers:{'Cache-Control':'no-store'}});
