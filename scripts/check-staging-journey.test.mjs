import test from 'node:test';
import assert from 'node:assert/strict';
import {verdict} from './check-staging-journey.mjs';

test('Une réponse HTTP réussie, un ancien rendu ou une revue incomplète ne valident pas le parcours',()=>{
  const checks=[390,1440].map(width=>({width,overflow:false,h1:1,lang:'fr',title:'Recette'}));
  const version={rid:'new',revision:3,checks};
  const s={state:'idle',calls:2,revision:3,selected:'new',versions:[version],build:{phase:'ready',revision:3},
    review:{decision:'verified',checks:1,revision:3},preview:'https://hws-site-builder-preview.imad-0cc.workers.dev/__hws_preview/test/'};
  assert.equal(verdict(s,'old'),null);
  assert.ok(verdict(s,'new'));
  for(const change of [{state:'paused',pauseReason:'provider'},{calls:0},{revision:4},{review:{...s.review,decision:'incomplete'}},
    {versions:[{...version,checks:checks.slice(1)}]},{preview:'https://example.org/'}])assert.ok(verdict({...s,...change},'old'));
});
