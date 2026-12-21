import express from 'express';
import type { Express } from 'express';
import fs from "node:fs";
import path from "node:path";
import {adminEntry} from './config'

export function serveStatic(app: Express) {
  const distPath = path.resolve(__dirname, "public");
  if (!fs.existsSync(distPath)) {
    throw new Error(
      `Could not find the build directory: ${distPath}, make sure to build the client first`,
    );
  }

  app.use(express.static(distPath));

  // Vite builds with base "./", so assets referenced by /book/:slug resolve
  // beneath /book/. Serve the same build directory at that prefix as well,
  // preserving Express' MIME type handling for CSS, JS, fonts, and images.
  app.use('/book', express.static(distPath));

  app.get('/book/:slug', (_req, res) => {
    res.set('Cache-Control', 'no-store')
    res.sendFile(path.join(distPath, 'index.html'))
  })

  app.get("/{*path}", (req, res) => {
    if(req.path.replace(/\/$/,'')!==adminEntry.path){res.sendStatus(404);return}
    res.set('Cache-Control','no-store')
    res.send(fs.readFileSync(path.join(distPath,'index.html'),'utf8').replace('<head>','<head><base href="/">'))
  });
}
