import './styles.css';
import { App } from './app';

const root = document.getElementById('app')!;
const app = new App(root);

// Handy for debugging from the console.
(window as unknown as { pdfEditor: App }).pdfEditor = app;
