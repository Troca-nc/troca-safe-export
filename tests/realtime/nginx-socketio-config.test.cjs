'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const root = path.resolve(__dirname, '../..')
const nginxConfig = fs.readFileSync(path.join(root, 'nginx/nginx.conf'), 'utf8')
const siteConfig = fs.readFileSync(path.join(root, 'nginx/sites/kalico.nc.conf'), 'utf8')

function socketLocations() {
  return [...siteConfig.matchAll(/location \^~ \/socket\.io\/ \{([\s\S]*?)\n    \}/g)].map((match) => match[1])
}

test('la configuration globale définit l upgrade et un limiteur Socket.IO séparé', () => {
  assert.match(nginxConfig, /map \$http_upgrade \$connection_upgrade\s*\{[\s\S]*default upgrade;[\s\S]*''\s+close;/)
  assert.match(nginxConfig, /limit_req_zone \$binary_remote_addr zone=socketio:10m\s+rate=300r\/m;/)
})

test('les modes HTTP et HTTPS routent Socket.IO vers le backend', () => {
  const locations = socketLocations()
  assert.equal(locations.length, 2)

  for (const location of locations) {
    assert.match(location, /limit_req zone=socketio burst=100 nodelay;/)
    assert.match(location, /proxy_pass http:\/\/backend;/)
    assert.match(location, /proxy_http_version 1\.1;/)
    assert.match(location, /proxy_set_header Upgrade \$http_upgrade;/)
    assert.match(location, /proxy_set_header Connection \$connection_upgrade;/)
    assert.match(location, /proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;/)
    assert.match(location, /proxy_read_timeout 75s;/)
    assert.match(location, /proxy_send_timeout 75s;/)
    assert.match(location, /proxy_buffering off;/)
    assert.match(location, /proxy_request_buffering off;/)
    assert.match(location, /add_header X-Kalico-Realtime-Upstream backend always;/)
  }
})
