import assert from 'node:assert/strict';

export const brief='Crée un site bilingue pour Atelier Sillage, en français sur / et anglais sur /en/. H1 Atelier Sillage. Affiche Samedi 10 h – 16 h et Saturday 10 am – 4 pm. Menu ouvre Visiter ou Visit. Ajoute les liens de langue English et Français et les préférences cookies. Sans services externes.';
export const edit='Atelier Sillage : change uniquement la fermeture du samedi à 17 h (5 pm en anglais).';

// A new visitor has neither Studio credentials nor a previous cookie choice.
export async function verifyVisitor(browser,url,rid,updated){
  for(const width of [390,1440]){
    const context=await browser.newContext({viewport:{width,height:width===390?844:900},hasTouch:width===390,serviceWorkers:'block'});
    try{
      const page=await context.newPage(),problems=[];page.setDefaultTimeout(8000);
      page.on('pageerror',()=>problems.push('script'));
      page.on('response',r=>{if(r.status()>=400)problems.push('HTTP');});
      await context.route('**/*',route=>{
        if(new URL(route.request().url()).origin!==new URL(url).origin){problems.push('external');return route.abort();}
        return route.continue();
      });
      const consent=name=>page.locator(`[data-hws-consent="${name}"]`);
      const check=async(response,lang)=>{
        assert.equal(response.status(),200);assert.equal(response.headers()['x-hws-release'],rid);
        assert.equal(await page.locator('html').getAttribute('lang'),lang);
        assert.equal(await page.locator('h1').innerText(),'Atelier Sillage');
        const hours=lang==='fr'?`Samedi 10 h – ${updated?'17':'16'} h`:`Saturday 10 am – ${updated?'5':'4'} pm`;
        await page.getByText(hours,{exact:true}).waitFor();
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      };
      await check(await page.goto(url),'fr');
      await consent('customize').click();assert.ok(!await consent('analytics').isChecked());assert.ok(!await consent('marketing').isChecked());
      await check(await page.reload(),'fr');await consent('reject').click();
      await check(await page.reload(),'fr');await consent('banner').waitFor({state:'hidden'});
      const menu=page.getByRole('button',{name:'Menu',exact:true});
      if(width===390)await menu.tap();else await menu.press('Enter');
      await page.getByText('Visiter',{exact:true}).waitFor();
      await consent('preferences').click();await consent('analytics').check();await consent('save').click();
      const english=page.waitForResponse(r=>r.request().isNavigationRequest()&&new URL(r.url()).pathname==='/en/');
      await page.getByRole('link',{name:'English'}).click();await check(await english,'en');
      await consent('preferences').click();assert.ok(await consent('analytics').isChecked());assert.ok(!await consent('marketing').isChecked());
      await consent('analytics').uncheck();await consent('save').click();await check(await page.reload(),'en');
      await consent('preferences').click();assert.ok(!await consent('analytics').isChecked());await consent('save').click();
      await menu.click();await page.getByText('Visit',{exact:true}).waitFor();
      await context.clearCookies();await page.evaluate(()=>{localStorage.clear();sessionStorage.clear();});
      await check(await page.goto(url),'fr');await consent('accept').click();await check(await page.reload(),'fr');
      await consent('preferences').click();assert.ok(await consent('analytics').isChecked());assert.ok(await consent('marketing').isChecked());
      assert.deepEqual(problems,[]);
    }finally{await context.close();}
  }
}
