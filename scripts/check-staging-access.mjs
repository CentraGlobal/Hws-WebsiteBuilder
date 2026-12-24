// Anonymous checks only. Never follow login redirects or print their query strings.
const hosts={
  staging:['/','/api/account','/api/projects','/recette/','/recette/api/projects'],
  preview:['/','/__hws_preview/invalid/'],
};
for(const [service,paths] of Object.entries(hosts)){
  const host=`hws-site-builder-${service}.imad-0cc.workers.dev`;
  for(const path of paths){
    try{
      const response=await fetch(`https://${host}${path}`,{
        redirect:'manual',headers:{Accept:'text/html'},signal:AbortSignal.timeout(10000),
      });
      await response.body?.cancel();
      const destination=URL.parse(response.headers.get('location')??'');
      const protectedRoute=[302,303,307].includes(response.status)&&
        destination?.origin==='https://centraglobal.cloudflareaccess.com'&&
        destination.pathname===`/cdn-cgi/access/login/${host}`;
      console.log(service,path,response.status,protectedRoute?'Access':'Redirection Access non confirmée');
      if(!protectedRoute)process.exitCode=1;
    }catch{
      console.error(service,path,'Vérification réseau impossible');process.exitCode=1;
    }
  }
}
