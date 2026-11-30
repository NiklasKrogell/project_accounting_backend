import { describe, expect, it } from 'vitest';
import { el, serializeXml, xmlDocument } from '../../src/lib/xml';

describe('serializeXml', () => {
  it('writes elements, attributes and text, closing empty elements', () => {
    expect(
      serializeXml(el('table', { class: 'statement' }, el('tr', {}, el('td', {}, 'Liikevaihto'), el('td')))),
    ).toBe('<table class="statement"><tr><td>Liikevaihto</td><td/></tr></table>');
  });

  it('escapes text and attribute values', () => {
    expect(serializeXml(el('p', { title: 'a "b" & <c> \'d\'' }, 'x < y & z > w'))).toBe(
      '<p title="a &quot;b&quot; &amp; &lt;c&gt; &apos;d&apos;">x &lt; y &amp; z &gt; w</p>',
    );
  });

  it('keeps line breaks in attribute values', () => {
    expect(serializeXml(el('x', { a: 'one\ntwo\tthree' }))).toBe('<x a="one&#10;two&#9;three"/>');
  });

  it("drops characters XML can't hold, from text and attributes", () => {
    expect(serializeXml(el('p', { a: 'ok\u0000\u000b' }, 'tab\there\u0001\u0008￾'))).toBe(
      '<p a="ok">tab\there</p>',
    );
  });

  it('leaves out null and undefined attributes, and false or null children', () => {
    expect(serializeXml(el('p', { a: null, b: undefined, c: 0 }, null, false, 'x', [el('br'), ['y']]))).toBe(
      '<p c="0">x<br/>y</p>',
    );
  });

  it('refuses a name that is not an XML name', () => {
    expect(() => serializeXml(el('bad name'))).toThrow();
    expect(() => serializeXml(el('p', { 'on"click': 'x' }))).toThrow();
  });
});

describe('xmlDocument', () => {
  it('declares the version and the encoding', () => {
    expect(xmlDocument(el('html'))).toBe('<?xml version="1.0" encoding="UTF-8"?>\n<html/>\n');
  });
});
