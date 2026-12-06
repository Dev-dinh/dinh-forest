import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const sourcePath = path.join(root, 'actions', 'r1-sdt-linked-export.js');
const outputPath = path.join(root, 'actions', 'actions-tags-r1-sdt-linked-export.yml');
const jsonPath = path.join(root, 'actions', 'actions-tags-r1-sdt-linked-export.json');
const source = fs.readFileSync(sourcePath, 'utf8').replace(/\r\n/g, '\n');
const indented = source.split('\n').map(line => `      ${line}`).join('\n');
const yaml = `type: ActionsTagsBackup
author: dinhtree
platformVersion: 10.0.6
pluginVersion: 2.6.2
timestamp: '2026-11-14T00:00:00.000Z'
actions:
  dinhtree-sdt-linked-export-r1:
    event: 0
    operation: 4
    data: |
${indented}
    shortcut: ""
    enabled: true
    menu: dinhtree SDT linked export r1
    name: dinhtree SDT linked export r1
    showInMenu:
      item: false
      collection: false
      tools: false
      reader: true
      readerAnnotation: false
`;

fs.writeFileSync(outputPath, yaml);
const action = {
    event: 0,
    operation: 4,
    data: source,
    shortcut: '',
    enabled: true,
    menu: 'dinhtree SDT linked export r1',
    name: 'dinhtree SDT linked export r1',
    showInMenu: {
        item: false,
        collection: false,
        tools: false,
        reader: true,
        readerAnnotation: false,
    },
};
fs.writeFileSync(jsonPath, JSON.stringify({
    type: 'ActionsTagsBackup',
    author: 'dinhtree',
    platformVersion: '10.0.6',
    pluginVersion: '2.6.2',
    timestamp: '2026-11-14T00:00:00.000Z',
    actions: { 'dinhtree-sdt-linked-export-r1': action },
}, null, 2));
console.log(outputPath);
console.log(jsonPath);
