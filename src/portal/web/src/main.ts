import { mount } from 'svelte';
import 'material-symbols/rounded.css';
import './styles.css';
import App from './App.svelte';

mount(App, { target: document.getElementById('app') as HTMLElement });
