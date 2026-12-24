// Test input only. Never part of the application, generator or sandbox image.
export function samplePage(source,english=false){
  const labels=english?['Accept all','Reject optional','Customize','Cookie preferences','Analytics','Marketing','Save']:['Tout accepter','Refuser les options','Personnaliser','Préférences cookies','Mesure','Publicité','Enregistrer'];
  const button=(name,index)=>`<button type="button" data-hws-consent="${name}">${labels[index]}</button>`;
  return source.replace(/<html[^>]*>/i,match=>match+'<meta name="viewport" content="width=device-width, initial-scale=1"><style>button{min-height:44px}</style>').replace('</html>',`
    <aside data-hws-consent="banner">${button('accept',0)}${button('reject',1)}${button('customize',2)}</aside>
    <div hidden id="choices"><label><input type="checkbox" data-hws-consent="analytics">${labels[4]}</label><label><input type="checkbox" data-hws-consent="marketing">${labels[5]}</label>${button('save',6)}</div>
    <footer>${button('preferences',3)}</footer>
    <script>
      const consent=n=>document.querySelector('[data-hws-consent="'+n+'"]');
      let saved;try{saved=JSON.parse(localStorage.getItem('choices'))}catch{}
      consent('banner').hidden=!!saved;
      const apply=(a,b)=>{saved=[a,b];try{localStorage.setItem('choices',JSON.stringify(saved))}catch{};consent('banner').hidden=true;document.querySelector('#choices').hidden=true};
      consent('accept').onclick=()=>apply(true,true);consent('reject').onclick=()=>apply(false,false);
      consent('preferences').onclick=consent('customize').onclick=()=>{
        consent('analytics').checked=!!saved?.[0];consent('marketing').checked=!!saved?.[1];document.querySelector('#choices').hidden=false;
      };
      consent('save').onclick=()=>apply(consent('analytics').checked,consent('marketing').checked);
    </script></html>`);
}
