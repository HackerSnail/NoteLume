import { test } from 'node:test'
import assert from 'node:assert/strict'
import { imageFileName } from '../../image-source.js'

test('image output proposes a real filename even if the renderer has a data URL', () => {
  const png = 'data:image/png;base64,QUJD'
  assert.equal(imageFileName(png, png), 'image.png')
  assert.equal(imageFileName('./assets/%E6%B5%8B%E8%AF%95%20photo.png?x=1#image', png), '测试 photo.png')
  assert.equal(imageFileName('path/100%.png', png), '100%.png')
  assert.equal(imageFileName('https://cdn.example.org/x?y=signed', 'data:image/jpeg;base64,AA=='), 'x.jpg')
  assert.equal(imageFileName('data:image/png;base64,AA==', 'data:image/gif;base64,AA=='), 'image.gif')
  assert.equal(imageFileName('folder/Album.JPEG', 'data:image/jpeg;base64,AA=='), 'Album.JPEG')
})

test('image output rejects unsafe or misleading path components and keeps a bounded extension', () => {
  const png = 'data:image/png;base64,AA=='
  assert.equal(imageFileName('https://cdn.example.org/a.png.exe?x', png), 'a.png')
  assert.equal(imageFileName('https://cdn.example.org/a.final.png?x', png), 'a.final.png')
  assert.equal(imageFileName('https://cdn.example.org/CON.sample.png', png), '_CON.sample.png')
  assert.equal(imageFileName('https://cdn.example.org/a.JPEG.php', 'data:image/jpeg;base64,AA=='), 'a.jpg')
  assert.equal(imageFileName('CON.png', png), '_CON.png')
  assert.equal(imageFileName('.hidden.bmp', png), 'hidden.png')
  assert.equal(imageFileName('%2e%2e%2fescape.png', png), '_escape.png')
  assert.equal(imageFileName('xx%0A%3A%22%5C.a', png), 'xx____.png')
  assert.ok(Buffer.byteLength(imageFileName('🌝'.repeat(320), png)) < 245)
})
