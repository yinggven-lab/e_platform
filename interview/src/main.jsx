import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import '../../src/styles.css';
import '../../src/business-chat.css';
import '../../src/ask/ask.css';
import '../../src/ask/evidence.css';
import './styles.css';

createRoot(document.getElementById('root')).render(<React.StrictMode><App /></React.StrictMode>);
