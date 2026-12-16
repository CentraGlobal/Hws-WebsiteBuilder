const knownApi = new Map([
  ['/api/workspace', 'workspace'], ['/api/draft', 'draft'], ['/api/assistant', 'assistant'],
  ['/api/publish', 'publish'], ['/api/publication', 'publish_status'], ['/api/media', 'upload'],
]);

export function routeClass(path: string) {
  if (path.startsWith('/s/')) return path.includes('/_media/') ? 'published_media' : 'published_page';
  if (path === '/api/projects') return 'projects';
  if (path.startsWith('/api/projects/')) path = path.replace(/^\/api\/projects\/[^/]+/, '/api');
  if (path.startsWith('/api/assistant/')) return path.endsWith('/messages') ? 'assistant' : 'assistant_metadata';
  if (path.startsWith('/api/media/')) return 'draft_media';
  return knownApi.get(path) ?? (path.startsWith('/api/') ? 'unknown_api' : 'asset');
}

export function recordRequest(path: string, status: number, start: number) {
  const route = routeClass(path);
  if (status < 429 && Math.random() >= (route === 'publish' || route === 'assistant' ? 0.25 : 0.03)) return;
  console.info({ event: 'hws_builder_request', route, status, duration_ms: Math.round(performance.now() - start) });
}
