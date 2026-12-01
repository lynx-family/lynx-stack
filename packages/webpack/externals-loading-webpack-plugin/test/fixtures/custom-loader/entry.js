import syncModule from 'pkg-sync';

globalThis.__sync = syncModule;
globalThis.__async = () => import('pkg-async');
globalThis.__twin = () => import('pkg-twin');
