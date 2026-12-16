import { Shapes } from 'lucide-react';

export function Brand() {
  return <a className="studio-brand" href="/" aria-label="HWS Studio — Tableau de bord"><span className="studio-brand-mark"><Shapes size={19}/></span><span><strong>HWS</strong> Studio</span></a>;
}

export function StudioFooter() {
  return <footer className="app-footer">Developed by <a href="https://www.hospitalitywebservices.com/" target="_blank" rel="noopener noreferrer">HWS</a><button type="button" data-hws-preferences>Préférences cookies</button></footer>;
}
