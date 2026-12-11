// Render assets/icon.svg to the PNG the VS Code Marketplace needs (it doesn't accept SVG icons).
import { mkdir } from 'node:fs/promises';
import sharp from 'sharp';

await mkdir('packages/vscode/images', { recursive: true });
await sharp('assets/icon.svg', { density: 384 }).resize(256, 256).png().toFile('packages/vscode/images/icon.png');
console.log('wrote packages/vscode/images/icon.png');
