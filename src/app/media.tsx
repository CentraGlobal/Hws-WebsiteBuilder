import { useEffect, useState } from 'react';
import { Image as ImageIcon, Search, Upload } from 'lucide-react';
import { imageTypes, maxImageBytes } from '../site/document';
import type { MediaAsset } from '../site/media';
import type { projectApi } from './api';
import { IconLabel } from './components';

const size = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });

export function MediaLibrary({ api, onSelect, active }: { api: ReturnType<typeof projectApi>; onSelect: (id: string) => void; active: string | null }) {
  const [assets, setAssets] = useState<MediaAsset[]>();
  const [revision, refresh] = useState(0);
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    void api.media(controller.signal).then(result => { if (!controller.signal.aborted) setAssets(result.assets); }, err => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Médiathèque indisponible.');
    });
    return () => controller.abort();
  }, [api, revision]);
  function search(name: string) { return name.normalize('NFD').replace(/\p{Mark}/gu, '').toLocaleLowerCase('fr'); }
  const visible = assets?.filter(asset => search(asset.name).includes(search(query.trim()))) ?? [];

  async function upload(file?: File) {
    if (!file) return;
    if (!imageTypes.some(type => type === file.type) || file.size > maxImageBytes) { setError('Choisissez une image JPEG, PNG ou WebP de 5 Mo maximum.'); return; }
    setUploading(true); setError('');
    try { await api.upload(file); setQuery(''); refresh(value => value + 1); }
    catch (error) { setError(error instanceof Error ? error.message : 'Impossible de téléverser cette image.'); }
    finally { setUploading(false); }
  }
  return <div className="media-library">
    <p className="small muted">Réutilisez une image déjà importée ou ajoutez un fichier à ce projet.</p>
    <div className="media-tools"><label className="search-field"><Search size={16}/><IconLabel>Rechercher une image</IconLabel><input placeholder="Nom de fichier…" value={query} onChange={event => setQuery(event.target.value)}/></label>
      <label className="upload-label"><Upload size={16}/>{uploading ? 'Import en cours…' : 'Importer'}<input type="file" aria-label="Importer dans la médiathèque" disabled={uploading} accept={imageTypes.join(',')} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void upload(file); }}/></label></div>
    {error && <div className="chat-banner" data-tone="error"><p role="alert">{error}</p><button type="button" className="button quiet" onClick={() => refresh(value => value + 1)}>Actualiser</button></div>}
    {!assets && !error && <p className="chat-empty" role="status">Chargement des images…</p>}
    {!!assets && !visible.length && <div className="chat-empty"><ImageIcon size={22}/><p>{query.trim() ? 'Aucune image ne correspond.' : 'Aucune image dans ce projet.'}</p></div>}
    {!!visible.length && <ul className="media-grid">{visible.map(asset => <li key={asset.id}><button type="button" onClick={() => onSelect(asset.id)} aria-pressed={asset.id === active}>
      <img src={api.imageUrl(asset.id)} alt="" width="160" height="110" loading="lazy"/><span>{asset.name}</span><small>{size.format(asset.bytes / 1024)} ko</small></button></li>)}</ul>}
  </div>;
}
