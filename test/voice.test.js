'use strict';

require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSpeech } = require('../src/handlers/voice');

const songs = [{ name: 'Now Playing' }, { name: 'Queen - Bohemian Rhapsody' }, { name: 'Don McLean - American Pie (Official Video)' }];

test('parseSpeech', () => {
    assert.deepEqual(parseSpeech('Hey 7Box, play Bohemian Rhapsody by Queen.', '7Box'), { name: 'play', args: 'Bohemian Rhapsody by Queen' });
    assert.deepEqual(parseSpeech(' Hey Seven Box, plane never gonna give you up.', '7box'), { name: 'play', args: 'never gonna give you up' });
    assert.deepEqual(parseSpeech(' Hey, Seven Box. Play. Never gonna give you up.', '7box'), { name: 'play', args: 'Never gonna give you up' });
    assert.deepEqual(parseSpeech(' Hey Seven Box, play American Pie now.', '7box'), { name: 'play', args: 'American Pie next:true', now: true });
    assert.deepEqual(parseSpeech(' Hey Seven Box. Play American Pie right now!', '7box'), { name: 'play', args: 'American Pie next:true', now: true });
    assert.deepEqual(parseSpeech(' Hey Seven Box, play American Pie next.', '7box'), { name: 'play', args: 'American Pie next:true', now: false });
    assert.deepEqual(parseSpeech('hey seven box change the volume to 50%', '7Box'), { name: 'volume', args: '50' });
    assert.deepEqual(parseSpeech('Hey, 7-Box, could you skip?', '7Box'), { name: 'skip', args: '' });
    assert.deepEqual(parseSpeech('Hey7box skip this song.', '7Box'), { name: 'skip', args: '' });
    assert.deepEqual(parseSpeech('Hey 7 Box, skip to American Pie in the queue.', '7Box', songs), { name: 'jump', args: '2' });
    assert.deepEqual(parseSpeech(' Hey 7 Box, skipped to American Pie.', '7Box', songs), { name: 'jump', args: '2' });
    assert.deepEqual(parseSpeech('Hey 7 Box, remove Bohemian Rhapsody from the queue', '7Box', songs), { name: 'remove', args: '1' });
    assert.deepEqual(parseSpeech('Hey 7 Box, remove song 2', '7Box', songs), { name: 'remove', args: '2' });
    assert.deepEqual(parseSpeech('Hey 7 Box, skip to Hotel California', '7Box', songs), { name: 'jump', missing: 'Hotel California' });
    assert.deepEqual(parseSpeech('Hey 7 Box, go to the previous song.', '7Box'), { name: 'previous', args: '' });
    assert.deepEqual(parseSpeech('Hey 7 Box, go back.', '7Box'), { name: 'previous', args: '' });
    assert.deepEqual(parseSpeech('Hey 7 Box, pause.', '7Box'), { name: 'pause', args: '' });
    assert.deepEqual(parseSpeech('Hey 7 Box, stop the music.', '7Box'), { name: 'pause', args: '' });
    assert.deepEqual(parseSpeech('Hey 7 Box, stop looping.', '7Box'), { name: 'loop', args: 'off' });
    assert.deepEqual(parseSpeech('Hey 7 Box, loop this song', '7Box'), { name: 'loop', args: 'song' });
    assert.deepEqual(parseSpeech('Hey 7 Box, resume', '7Box'), { name: 'resume', args: '' });
    assert.deepEqual(parseSpeech("Hey 7 Box, what's playing?", '7Box'), { name: 'nowplaying', args: '' });
    assert.deepEqual(parseSpeech('Hey 7 Box, shuffle the queue', '7Box'), { name: 'shuffle', args: '' });
    assert.equal(parseSpeech('Hey 7Box.', '7Box'), null);
    assert.equal(parseSpeech('play some music', '7Box'), null);
});
