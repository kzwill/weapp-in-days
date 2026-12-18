'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { parseWxml, renderHTML } = require('../tools/preview/build')

test('preview keeps WXML scope, comparison operators and bindings', () => {
  const [wrap] = parseWxml(`
    <block wx:for="{{list}}" wx:for-item="food">
      <view wx:if="{{food.qty > 0 && food.qty < 5}}">{{food.name}} &amp; {{food.qty}}</view>
      <!-- implementation detail -->
      <input wx:else bind:input="change" />
    </block>`)
  assert.equal(wrap.attrs['wx:for-item'], 'food')
  assert.equal(wrap.children.length, 2)
  assert.equal(wrap.children[0].attrs['wx:if'], '{{food.qty > 0 && food.qty < 5}}')
  assert.equal(wrap.children[0].children[0].text, '{{food.name}} & {{food.qty}}')
  assert.equal(wrap.children[1].attrs['wx:else'], true)
  assert.equal(wrap.children[1].attrs['bind:input'], 'change')
  assert.throws(() => parseWxml('<view><text></view>'))
})

test('preview bundles script delimiters as literal text', () => {
  const html = renderHTML({ tree: [], modules: { '/demo.js': "const s = '</script><p>a</p>'" } })
  assert.equal(html.match(/<\/script>/gi).length, 1)
  assert.doesNotThrow(() => new Function(html.split('<script>')[1].split('</script>')[0]))
})
