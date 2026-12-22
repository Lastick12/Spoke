import React from 'react';
import ReactDOM from 'react-dom/client';
import { installTransportPatch } from './network/transportPatch';
import { App } from './App';
import './styles.css';
import './workspace.css';

// Install RTCPeerConnection wrapper before LiveKit SDK creates any PeerConnection
installTransportPatch();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
