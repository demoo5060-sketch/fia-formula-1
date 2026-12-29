import './ui/style.css';
import { App } from './ui/app';

const root = document.getElementById('app');
if (!root) throw new Error('App root not found');
const app = new App(root);
app.boot();

// Expose for debugging in the browser console (and for the smoke test).
(window as unknown as { fiaApp: App }).fiaApp = app;
