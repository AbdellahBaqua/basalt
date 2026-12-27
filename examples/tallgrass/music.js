/**
 * A small jukebox that plays YouTube through YouTube's own embedded player.
 * Nothing is loaded from YouTube until the first track is played. The player has to stay visible while it plays:
 * YouTube's rules ask for at least 200 by 200 pixels with nothing on top.
 */

const API = 'https://www.youtube.com/iframe_api';

/** Track ids are 11 characters; playlist ids vary. */
const VIDEO = /^[\w-]{11}$/;
const LIST = /^[\w-]{12,64}$/;

/** What a YouTube link points at: `{ video }`, `{ list }`, or null when it isn't one. */
export function parseLink(text) {
  const trimmed = text.trim();
  if (VIDEO.test(trimmed)) return { video: trimmed };
  let url;
  try { url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`); } catch { return null; }
  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, ''), path = url.pathname.split('/').filter(Boolean);
  let video = null;
  if (host === 'youtu.be') video = path[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') video = ['shorts', 'embed', 'live', 'v'].includes(path[0]) ? path[1] : url.searchParams.get('v');
  else return null;
  if (video && VIDEO.test(video)) return { video };
  const list = url.searchParams.get('list');
  return list && LIST.test(list) ? { list } : null;
}

export const searchLink = (text) => `https://www.youtube.com/results?search_query=${encodeURIComponent(text.trim())}`;

/** What went wrong, for the numbers YouTube's player reports. */
const PROBLEMS = {
  2: 'YouTube doesn\u2019t recognize that link.',
  5: 'YouTube\u2019s player couldn\u2019t play that one.',
  100: 'That video was removed or is private.',
  101: 'Its owner doesn\u2019t allow it to be played outside YouTube.',
  150: 'Its owner doesn\u2019t allow it to be played outside YouTube.',
  153: 'YouTube refused to play inside this page.',
};

/** From the musician's own channel. */
const STARTERS = [{ video: 'g6hY7dB54bc', title: '2 Hour Synthwave Mix, by White Bat Audio' }];

export class Music {
  /** `mount` is the box the player goes in. `onChange` runs whenever something worth showing changes. */
  constructor({ mount, store = null, onChange = () => {}, loadApi = loadYouTube }) {
    this.mount = mount;
    this.store = store;
    this.onChange = onChange;
    this.loadApi = loadApi;
    let saved = null;
    try { saved = JSON.parse(store?.get('music') ?? 'null'); } catch { /* Damaged: start afresh. */ }
    const good = (t) => t && ((typeof t.video === 'string' && VIDEO.test(t.video)) || (typeof t.list === 'string' && LIST.test(t.list)));
    this.tracks = (Array.isArray(saved?.tracks) ? saved.tracks.filter(good) : STARTERS).map((t) => ({ ...t, title: String(t.title ?? 'YouTube track') }));
    this.volume = Number.isFinite(saved?.volume) ? Math.min(100, Math.max(0, saved.volume)) : 50;
    this.current = -1;
    this.playing = false;
    this.problem = '';
    this._player = null;
  }

  /** Adds what a link points at. Returns its place in the list, or -1 if it isn't a YouTube link. */
  add(text) {
    const link = parseLink(text);
    if (!link) return -1;
    const known = this.tracks.findIndex((t) => (link.video ? t.video === link.video : t.list === link.list));
    if (known >= 0) return known;
    this.tracks.push({ ...link, title: link.list ? 'YouTube playlist' : 'YouTube track' });
    this._changed();
    return this.tracks.length - 1;
  }

  remove(index) {
    if (!this.tracks[index]) return;
    const wasCurrent = index === this.current;
    this.tracks.splice(index, 1);
    if (index < this.current) this.current--;
    else if (wasCurrent) this.stop();
    this._changed();
  }

  async play(index) {
    const track = this.tracks[index];
    if (!track) return;
    this.current = index;
    this.problem = '';
    this.mount.hidden = false;
    this.onChange();
    try {
      this._ready ??= this._create();
      await this._ready;
    } catch {
      this._ready = null;
      this.mount.hidden = true;
      this.current = -1;
      this.problem = 'YouTube can\u2019t be reached. Check the connection, or whether an ad blocker stops it.';
      this.onChange();
      return;
    }
    // Another track may have been picked while YouTube was loading.
    if (this.tracks[this.current] !== track) return;
    if (track.list) this._player.loadPlaylist({ listType: 'playlist', list: track.list, index: 0 });
    else this._player.loadVideoById(track.video);
  }

  toggle() {
    if (this.current < 0) this.play(0);
    else if (this.playing) this._player?.pauseVideo();
    else this._player?.playVideo();
  }

  /** The next song: inside a playlist first, then down the list, and around to the top. */
  skip(by = 1) {
    if (!this.tracks.length) return;
    const inside = this.tracks[this.current]?.list && this._player?.getPlaylist?.(), at = this._player?.getPlaylistIndex?.() + by;
    if (inside && at >= 0 && at < inside.length) {
      if (by > 0) this._player.nextVideo();
      else this._player.previousVideo();
      return;
    }
    this.play((this.current + by + this.tracks.length) % this.tracks.length);
  }

  setVolume(volume) {
    this.volume = volume;
    this._player?.setVolume(volume);
    this._save();
  }

  /** Stops the music and puts the player away. */
  stop() {
    this.current = -1;
    this.playing = false;
    this._player?.stopVideo();
    this.mount.hidden = true;
    this.onChange();
  }

  async _create() {
    const YT = await this.loadApi(), place = document.createElement('div');
    this.mount.replaceChildren(place);
    await new Promise((resolve, reject) => {
      const late = setTimeout(() => reject(new Error('The player did not start')), 15000);
      this._player = new YT.Player(place, {
        width: '100%', height: '100%',
        playerVars: { playsinline: 1, rel: 0, origin: location.origin },
        events: {
          onReady: () => { clearTimeout(late); this._player.setVolume(this.volume); resolve(); },
          onStateChange: ({ data }) => this._state(data),
          onError: ({ data }) => this._failed(data),
        },
      });
    });
  }

  _state(state) {
    if (this.current < 0) return;
    this.playing = state === 1 || state === 3;
    if (state === 1) {
      this.problem = '';
      const title = this._player.getVideoData?.()?.title, track = this.tracks[this.current];
      if (title && !track.list && track.title !== title) { track.title = title; this._save(); }
      this.now = title || track.title;
    }
    // 0 is the end of a song, or of the last song in a playlist.
    if (state === 0) {
      const list = this._player.getPlaylist?.(), more = this.tracks[this.current].list && list && this._player.getPlaylistIndex() < list.length - 1;
      if (!more) this.play((this.current + 1) % this.tracks.length);
    }
    this.onChange();
  }

  _failed(code) {
    this.playing = false;
    this.problem = PROBLEMS[code] ?? 'YouTube couldn\u2019t play that one.';
    this.onChange();
  }

  _changed() { this._save(); this.onChange(); }
  _save() { this.store?.set('music', JSON.stringify({ volume: this.volume, tracks: this.tracks.map(({ video, list, title }) => ({ video, list, title })) })); }
}

let loading = null;
/** Loads YouTube's player script once. It announces itself by calling a global function. */
function loadYouTube() {
  loading ??= new Promise((resolve, reject) => {
    if (window.YT?.Player) { resolve(window.YT); return; }
    const script = document.createElement('script');
    script.src = API;
    const fail = () => { loading = null; script.remove(); reject(new Error('YouTube is unreachable')); };
    const late = setTimeout(fail, 15000);
    script.onerror = () => { clearTimeout(late); fail(); };
    window.onYouTubeIframeAPIReady = () => { clearTimeout(late); resolve(window.YT); };
    document.head.append(script);
  });
  return loading;
}
