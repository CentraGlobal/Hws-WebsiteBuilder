// One undo point per project. Images are immutable while referenced; the
// previous tree is a subset of the current image paths until undo consumes it.
export function sourceHistory(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS source_history (
    scope TEXT, project TEXT, revision INTEGER, tree TEXT, PRIMARY KEY(scope, project))`);
  const prior=db.prepare('SELECT revision,tree FROM source_history WHERE scope=? AND project=?');
  const remove=db.prepare('DELETE FROM source_history WHERE scope=? AND project=?');
  const forget=db.prepare('DELETE FROM project_images WHERE scope=? AND project=? AND path=?');
  const write=db.prepare('INSERT OR REPLACE INTO source_history VALUES (?,?,?,?)');
  return {
    remember(s) {
      if(!s.files.length)return;
      write.run(s.scope,s.id,s.version,JSON.stringify({files:s.files,entry:s.entry,recipe:s.recipe}));
      s.previousRevision=s.version;
    },
    restore(s) {
      const row=prior.get(s.scope,s.id);
      if(!row||row.revision!==s.previousRevision)return false;
      const tree=JSON.parse(row.tree),before=new Map(tree.files);
      for(const [path,file] of s.files)if(typeof file==='object'&&!before.has(path))forget.run(s.scope,s.id,path);
      Object.assign(s,{entry:undefined,recipe:undefined},tree);
      delete s.previousRevision;
      remove.run(s.scope,s.id);
      return true;
    },
  };
}
