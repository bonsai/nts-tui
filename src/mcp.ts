import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  getLiveBroadcasts,
  getMixtapes,
  searchShowsEpisodes,
  getShowDetails,
  getShowEpisodes,
  resolveStream,
  getStreamUrls,
  formatBroadcast,
  formatMixtape,
  getEpisodeTracklist,
  formatTracklistTrack,
  scrobbleToLastFm,
  scrobbleToListenBrainz,
  updateNowPlayingLastFm,
  updateNowPlayingListenBrainz,
  getLastFmAuthUrl,
  getLastFmSessionKey,
} from './api.js';
import { NTSApiError } from './api.js';
import { RadioPlayer } from './player.js';
import { appendPlay } from './history.js';
import { fetchIcecastMetadata, type IcecastMetadata } from './icecast.js';

const server = new Server(
  {
    name: 'nts-tui',
    version: '1.2.0',
  },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  }
);

const SearchSchema = z.object({
  query: z.string().describe('Search query for shows or episodes'),
});

const ShowDetailsSchema = z.object({
  alias: z.string().describe('Show alias (from search results or URL)'),
});

const ShowEpisodesSchema = z.object({
  alias: z.string().describe('Show alias'),
  page: z.number().int().positive().optional().default(1).describe('Page number (default: 1)'),
});

const ResolveStreamSchema = z.object({
  url: z.string().url().describe('SoundCloud or Mixcloud URL to resolve to HLS stream'),
});

const TracklistSchema = z.object({
  showAlias: z.string().describe('Show alias (e.g., "benedek")'),
  episodeAlias: z.string().describe('Episode alias (e.g., "benedek-19th-august-2022")'),
  broadcastStart: z.string().optional().describe('Broadcast start timestamp (ISO 8601) for calculating track timestamps'),
});

const LastFmAuthSchema = z.object({
  apiKey: z.string().optional().describe('Last.fm API key (or set LASTFM_API_KEY env var)'),
  apiSecret: z.string().optional().describe('Last.fm API secret (or set LASTFM_API_SECRET env var)'),
  sessionKey: z.string().optional().describe('Last.fm session key (from auth, or set LASTFM_SESSION_KEY env var)'),
});

const ListenBrainzAuthSchema = z.object({
  token: z.string().describe('ListenBrainz user token (from https://listenbrainz.org/settings/)'),
});

const ScrobbleTrackSchema = z.object({
  artist: z.string(),
  track: z.string(),
  timestamp: z.number().describe('UNIX timestamp when track started playing'),
  album: z.string().optional(),
  duration: z.number().optional().describe('Track duration in seconds'),
  mbid: z.string().optional().describe('MusicBrainz recording ID'),
  chosenByUser: z.boolean().optional().default(false).describe('False for radio/DJ-selected tracks'),
});

const ScrobbleSchema = z.object({
  tracks: z.array(ScrobbleTrackSchema).min(1).max(50).describe('Tracks to scrobble (max 50)'),
});

const NowPlayingSchema = z.object({
  artist: z.string(),
  track: z.string(),
  album: z.string().optional(),
  duration: z.number().optional(),
  mbid: z.string().optional(),
});

const LastFmOAuthUrlSchema = z.object({
  apiKey: z.string().describe('Last.fm API key'),
  callbackUrl: z.string().url().optional().describe('Optional callback URL'),
});

const LastFmOAuthTokenSchema = z.object({
  apiKey: z.string().describe('Last.fm API key'),
  apiSecret: z.string().describe('Last.fm API secret'),
  token: z.string().describe('Token received from OAuth callback'),
});

const PlaySchema = z.object({
  source: z.enum(['ch1', 'ch2']).optional().describe("Live channel to play: 'ch1' = NTS Channel 1, 'ch2' = NTS Channel 2"),
  url: z.string().url().optional().describe('Direct stream URL to play (from nts_stream_urls / nts_mixtapes / nts_resolve_stream). Takes precedence over source'),
  volume: z.number().min(0).max(100).optional().describe('Startup volume 0-100 (default: ffplay native)'),
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'nts_play',
      description: 'Start playing NTS Radio through local ffplay. Pass source ("ch1"/"ch2") for live radio, or url (stream URL from nts_stream_urls / nts_mixtapes / nts_resolve_stream). Single playback slot: a new call replaces current playback',
      inputSchema: {
        type: 'object',
        properties: {
          source: { type: 'string', enum: ['ch1', 'ch2'], description: "Live channel: 'ch1' = NTS Channel 1, 'ch2' = NTS Channel 2" },
          url: { type: 'string', description: 'Direct stream URL (from nts_stream_urls / nts_mixtapes / nts_resolve_stream). Takes precedence over source' },
          volume: { type: 'number', minimum: 0, maximum: 100, description: 'Startup volume 0-100' },
        },
      },
    },
    {
      name: 'nts_stop',
      description: 'Stop playback started by nts_play',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'nts_status',
      description: 'Get current playback status (playing or stopped, url, label, startedAt) plus current on-air track via Icecast metadata (nowPlaying) for live channels',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'nts_live_now',
      description: 'Get currently playing shows on NTS Radio Channel 1 and Channel 2',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'nts_mixtapes',
      description: 'Get all NTS Infinite Mixtapes with stream URLs',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'nts_search',
      description: 'Search NTS shows and episodes',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query' },
        },
        required: ['query'],
      },
    },
    {
      name: 'nts_show_details',
      description: 'Get detailed information about a specific NTS show',
      inputSchema: {
        type: 'object',
        properties: {
          alias: { type: 'string', description: 'Show alias from search or URL' },
        },
        required: ['alias'],
      },
    },
    {
      name: 'nts_show_episodes',
      description: 'Get paginated episodes for a specific NTS show',
      inputSchema: {
        type: 'object',
        properties: {
          alias: { type: 'string', description: 'Show alias' },
          page: { type: 'number', description: 'Page number (default: 1)' },
        },
        required: ['alias'],
      },
    },
    {
      name: 'nts_resolve_stream',
      description: 'Resolve a SoundCloud/Mixcloud URL to an HLS stream URL',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'SoundCloud or Mixcloud episode URL' },
        },
        required: ['url'],
      },
    },
    {
      name: 'nts_stream_urls',
      description: 'Get direct stream URLs for NTS Channel 1 and Channel 2 (Icecast and HLS)',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'nts_episode_tracklist',
      description: 'Get tracklist for an archived NTS episode with timestamps',
      inputSchema: {
        type: 'object',
        properties: {
          showAlias: { type: 'string', description: 'Show alias (e.g., "benedek")' },
          episodeAlias: { type: 'string', description: 'Episode alias (e.g., "benedek-19th-august-2022")' },
          broadcastStart: { type: 'string', description: 'Broadcast start timestamp (ISO 8601) for calculating track timestamps' },
        },
        required: ['showAlias', 'episodeAlias'],
      },
    },
    {
      name: 'nts_scrobble_lastfm',
      description: 'Scrobble tracks to Last.fm (apiKey/apiSecret/sessionKey can be set via env vars LASTFM_API_KEY/LASTFM_API_SECRET/LASTFM_SESSION_KEY)',
      inputSchema: {
        type: 'object',
        properties: {
          apiKey: { type: 'string', description: 'Last.fm API key (or set LASTFM_API_KEY env var)' },
          apiSecret: { type: 'string', description: 'Last.fm API secret (or set LASTFM_API_SECRET env var)' },
          sessionKey: { type: 'string', description: 'Last.fm session key (from auth, or set LASTFM_SESSION_KEY env var)' },
          tracks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                artist: { type: 'string' },
                track: { type: 'string' },
                timestamp: { type: 'number', description: 'UNIX timestamp when track started playing' },
                album: { type: 'string' },
                duration: { type: 'number', description: 'Track duration in seconds' },
                mbid: { type: 'string', description: 'MusicBrainz recording ID' },
                chosenByUser: { type: 'boolean', default: false, description: 'False for radio/DJ-selected tracks' },
              },
              required: ['artist', 'track', 'timestamp'],
            },
            minItems: 1,
            maxItems: 50,
          },
        },
        required: ['tracks'],
      },
    },
    {
      name: 'nts_scrobble_listenbrainz',
      description: 'Scrobble tracks to ListenBrainz (requires user token)',
      inputSchema: {
        type: 'object',
        properties: {
          token: { type: 'string', description: 'ListenBrainz user token (from https://listenbrainz.org/settings/)' },
          tracks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                artist: { type: 'string' },
                track: { type: 'string' },
                timestamp: { type: 'number', description: 'UNIX timestamp when track started playing' },
                album: { type: 'string' },
                duration: { type: 'number', description: 'Track duration in seconds' },
                mbid: { type: 'string', description: 'MusicBrainz recording ID' },
                chosenByUser: { type: 'boolean', default: false, description: 'False for radio/DJ-selected tracks' },
              },
              required: ['artist', 'track', 'timestamp'],
            },
            minItems: 1,
            maxItems: 50,
          },
        },
        required: ['token', 'tracks'],
      },
    },
    {
      name: 'nts_now_playing_lastfm',
      description: 'Update Last.fm now playing status (apiKey/apiSecret/sessionKey can be set via env vars)',
      inputSchema: {
        type: 'object',
        properties: {
          apiKey: { type: 'string', description: 'Last.fm API key (or set LASTFM_API_KEY env var)' },
          apiSecret: { type: 'string', description: 'Last.fm API secret (or set LASTFM_API_SECRET env var)' },
          sessionKey: { type: 'string', description: 'Last.fm session key (from auth, or set LASTFM_SESSION_KEY env var)' },
          artist: { type: 'string' },
          track: { type: 'string' },
          album: { type: 'string' },
          duration: { type: 'number' },
          mbid: { type: 'string' },
        },
        required: ['artist', 'track'],
      },
    },
    {
      name: 'nts_now_playing_listenbrainz',
      description: 'Update ListenBrainz now playing status',
      inputSchema: {
        type: 'object',
        properties: {
          token: { type: 'string', description: 'ListenBrainz user token (from https://listenbrainz.org/settings/)' },
          artist: { type: 'string' },
          track: { type: 'string' },
          album: { type: 'string' },
          duration: { type: 'number' },
          mbid: { type: 'string' },
        },
        required: ['token', 'artist', 'track'],
      },
    },
    {
      name: 'nts_lastfm_oauth_url',
      description: 'Get Last.fm OAuth authorization URL',
      inputSchema: {
        type: 'object',
        properties: {
          apiKey: { type: 'string', description: 'Last.fm API key' },
          callbackUrl: { type: 'string', description: 'Optional callback URL' },
        },
        required: ['apiKey'],
      },
    },
    {
      name: 'nts_lastfm_oauth_token',
      description: 'Exchange OAuth token for Last.fm session key (apiKey/apiSecret can be set via env vars)',
      inputSchema: {
        type: 'object',
        properties: {
          apiKey: { type: 'string', description: 'Last.fm API key (or set LASTFM_API_KEY env var)' },
          apiSecret: { type: 'string', description: 'Last.fm API secret (or set LASTFM_API_SECRET env var)' },
          token: { type: 'string', description: 'Token received from OAuth callback' },
        },
        required: ['token'],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case 'nts_play': {
        const input = PlaySchema.parse(args ?? {});
        let url: string;
        let label: string;
        if (input.url) {
          url = input.url;
          label = 'custom stream';
        } else if (input.source) {
          const streams = getStreamUrls();
          url = input.source === 'ch1' ? streams.channel1.icecast : streams.channel2.icecast;
          label = `NTS Channel ${input.source === 'ch1' ? '1' : '2'} (live)`;
        } else {
          throw new Error('Either source (ch1/ch2) or url is required');
        }
        const st = player.play(url, label, { volume: input.volume, owner: 'mcp' });
        // 履歴にも記録（TUI の stats ビューに AI 再生分も反映する）
        appendPlay({
          stationIndex: -1,
          stationName: label,
          stationKind: 'mcp',
          subtitle: input.source ? 'via MCP (AI selected)' : url,
        });
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ status: 'playing', ...st, note: 'Audio is played by local ffplay. Use nts_stop to stop.' }, null, 2),
            },
          ],
        };
      }
      case 'nts_stop': {
        const stopped = player.stop();
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ status: 'stopped', wasPlaying: stopped }, null, 2),
            },
          ],
        };
      }
      case 'nts_status': {
        const st = player.status();
        if (st.playing && st.url) {
          const nowPlaying = await getNowPlaying(st.url);
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ ...st, nowPlaying: nowPlaying ?? undefined }, null, 2),
              },
            ],
          };
        }
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(st, null, 2),
            },
          ],
        };
      }
      case 'nts_live_now': {
        const live = await getLiveBroadcasts();
        const channels = live.results.map((ch) => formatBroadcast(ch, ch.channel_name as '1' | '2'));
        
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                timestamp: new Date().toISOString(),
                channels,
              }, null, 2),
            },
          ],
        };
      }

      case 'nts_mixtapes': {
        const mixtapes = await getMixtapes();
        const formatted = mixtapes.results.map(formatMixtape);
        
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                timestamp: new Date().toISOString(),
                mixtapes: formatted,
              }, null, 2),
            },
          ],
        };
      }

      case 'nts_search': {
        const { query } = SearchSchema.parse(args);
        const results = await searchShowsEpisodes(query);
        
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                query,
                timestamp: new Date().toISOString(),
                results: results.results,
              }, null, 2),
            },
          ],
        };
      }

      case 'nts_show_details': {
        const { alias } = ShowDetailsSchema.parse(args);
        const show = await getShowDetails(alias);
        const episodes = show.embeds?.episodes?.results || [];
        
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                alias,
                timestamp: new Date().toISOString(),
                show: {
                  name: show.name,
                  alias: show.alias,
                  description: show.description,
                  descriptionHtml: show.description_html,
                  location: show.location_long,
                  genres: show.genres.map(g => g.value),
                  moods: show.moods.map(m => m.value),
                  artwork: show.media.picture_large || show.media.picture_medium,
                  externalLinks: show.external_links,
                  recentEpisodes: episodes.slice(0, 5).map(ep => ({
                    alias: ep.alias,
                    title: ep.name,
                    broadcast: ep.broadcast,
                    artwork: ep.media.picture_large || ep.media.picture_medium,
                    mixcloud: ep.audio_sources.find(s => s.source === 'mixcloud')?.url || null,
                  })),
                },
              }, null, 2),
            },
          ],
        };
      }

      case 'nts_show_episodes': {
        const { alias, page } = ShowEpisodesSchema.parse(args);
        const episodes = await getShowEpisodes(alias, page);
        
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                alias,
                page,
                timestamp: new Date().toISOString(),
                episodes: episodes.results.map(ep => ({
                  alias: ep.alias,
                  title: ep.title,
                  broadcast: ep.broadcast,
                  description: ep.description,
                  artwork: ep.media.picture_large || ep.media.picture_medium,
                  mixcloud: ep.mixcloud,
                  audioSources: ep.audio_sources,
                  genres: ep.genres.map(g => g.value),
                  moods: ep.moods.map(m => m.value),
                })),
                nextPage: episodes.next,
              }, null, 2),
            },
          ],
        };
      }

      case 'nts_resolve_stream': {
        const { url } = ResolveStreamSchema.parse(args);
        const resolved = await resolveStream(url);
        
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                originalUrl: url,
                timestamp: new Date().toISOString(),
                hlsUrl: resolved.hls_url,
                streamUrl: resolved.stream_url,
              }, null, 2),
            },
          ],
        };
      }

      case 'nts_stream_urls': {
        const streams = getStreamUrls();
        
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                timestamp: new Date().toISOString(),
                streams,
              }, null, 2),
            },
          ],
        };
      }

      case 'nts_episode_tracklist': {
        const { showAlias, episodeAlias, broadcastStart } = TracklistSchema.parse(args);
        const tracklist = await getEpisodeTracklist(showAlias, episodeAlias);
        const startTime = broadcastStart || tracklist.results[0]?.offset ? undefined : undefined;
        
        // Get broadcast start from episode if not provided
        let broadcastStartTime = broadcastStart;
        if (!broadcastStartTime) {
          // Try to get from episode details
          try {
            const episode = await getShowEpisodes(showAlias, 1);
            const ep = episode.results.find(e => e.episode_alias === episodeAlias);
            if (ep) broadcastStartTime = ep.broadcast;
          } catch {}
        }
        
        const formatted = tracklist.results.map(t => formatTracklistTrack(t, broadcastStartTime || ''));
        
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                showAlias,
                episodeAlias,
                timestamp: new Date().toISOString(),
                trackCount: tracklist.metadata.resultset.count,
                tracks: formatted,
              }, null, 2),
            },
          ],
        };
      }

      case 'nts_scrobble_lastfm': {
        const parsed = z.object({
          apiKey: z.string().optional(),
          apiSecret: z.string().optional(),
          sessionKey: z.string().optional(),
          tracks: z.array(ScrobbleTrackSchema),
        }).parse(args);
        const result = await scrobbleToLastFm(parsed, parsed.tracks);
        
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                timestamp: new Date().toISOString(),
                service: 'lastfm',
                ...result,
              }, null, 2),
            },
          ],
        };
      }

      case 'nts_scrobble_listenbrainz': {
        const parsed = z.object({
          token: z.string(),
          tracks: z.array(ScrobbleTrackSchema),
        }).parse(args);
        const result = await scrobbleToListenBrainz(parsed.token, parsed.tracks);
        
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                timestamp: new Date().toISOString(),
                service: 'listenbrainz',
                ...result,
              }, null, 2),
            },
          ],
        };
      }

      case 'nts_now_playing_lastfm': {
        const parsed = z.object({
          apiKey: z.string().optional(),
          apiSecret: z.string().optional(),
          sessionKey: z.string().optional(),
          artist: z.string(),
          track: z.string(),
          album: z.string().optional(),
          duration: z.number().optional(),
          mbid: z.string().optional(),
        }).parse(args);
        await updateNowPlayingLastFm(parsed, { artist: parsed.artist, track: parsed.track, album: parsed.album, duration: parsed.duration, mbid: parsed.mbid, timestamp: Math.floor(Date.now() / 1000) });
        
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                timestamp: new Date().toISOString(),
                service: 'lastfm',
                status: 'now_playing_updated',
              }, null, 2),
            },
          ],
        };
      }

      case 'nts_now_playing_listenbrainz': {
        const parsed = z.object({
          token: z.string(),
          artist: z.string(),
          track: z.string(),
          album: z.string().optional(),
          duration: z.number().optional(),
          mbid: z.string().optional(),
        }).parse(args);
        await updateNowPlayingListenBrainz(parsed.token, { artist: parsed.artist, track: parsed.track, album: parsed.album, duration: parsed.duration, mbid: parsed.mbid, timestamp: Math.floor(Date.now() / 1000) });
        
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                timestamp: new Date().toISOString(),
                service: 'listenbrainz',
                status: 'now_playing_updated',
              }, null, 2),
            },
          ],
        };
      }

      case 'nts_lastfm_oauth_url': {
        const { apiKey, callbackUrl } = LastFmOAuthUrlSchema.parse(args);
        const authUrl = getLastFmAuthUrl(apiKey, callbackUrl);
        
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                timestamp: new Date().toISOString(),
                authUrl,
                instructions: '1. Open authUrl in browser 2. User authorizes app 3. Last.fm redirects to callback with token 4. Use nts_lastfm_oauth_token with the token',
              }, null, 2),
            },
          ],
        };
      }

      case 'nts_lastfm_oauth_token': {
        const { apiKey, apiSecret, token } = LastFmOAuthTokenSchema.parse(args);
        const sessionKey = await getLastFmSessionKey(apiKey, apiSecret, token);
        
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                timestamp: new Date().toISOString(),
                sessionKey,
                instructions: 'Save this sessionKey for use with nts_scrobble_lastfm and nts_now_playing_lastfm',
              }, null, 2),
            },
          ],
        };
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (error) {
    if (error instanceof NTSApiError) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              error: 'API Error',
              message: error.message,
              statusCode: error.statusCode,
            }, null, 2),
          },
        ],
        isError: true,
      };
    }
    
    if (error instanceof z.ZodError) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              error: 'Validation Error',
              issues: error.issues,
            }, null, 2),
          },
        ],
        isError: true,
      };
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            error: 'Internal Error',
            message: error instanceof Error ? error.message : String(error),
          }, null, 2),
        },
      ],
      isError: true,
    };
  }
});

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: 'nts://live',
      name: 'NTS Live Now',
      description: 'Currently playing shows on NTS Channel 1 and 2',
      mimeType: 'application/json',
    },
    {
      uri: 'nts://mixtapes',
      name: 'NTS Infinite Mixtapes',
      description: 'All NTS Infinite Mixtapes with stream URLs',
      mimeType: 'application/json',
    },
    {
      uri: 'nts://streams',
      name: 'NTS Stream URLs',
      description: 'Direct stream URLs for NTS channels (Icecast and HLS)',
      mimeType: 'application/json',
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const { uri } = request.params;

  try {
    switch (uri) {
      case 'nts://live': {
        const live = await getLiveBroadcasts();
        const channels = live.results.map((ch) => formatBroadcast(ch, ch.channel_name as '1' | '2'));
        
        return {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify({
                timestamp: new Date().toISOString(),
                channels,
              }, null, 2),
            },
          ],
        };
      }

      case 'nts://mixtapes': {
        const mixtapes = await getMixtapes();
        const formatted = mixtapes.results.map(formatMixtape);
        
        return {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify({
                timestamp: new Date().toISOString(),
                mixtapes: formatted,
              }, null, 2),
            },
          ],
        };
      }

      case 'nts://streams': {
        const streams = getStreamUrls();
        
        return {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify({
                timestamp: new Date().toISOString(),
                streams,
              }, null, 2),
            },
          ],
        };
      }

      default:
        throw new Error(`Unknown resource: ${uri}`);
    }
  } catch (error) {
    if (error instanceof NTSApiError) {
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify({
              error: 'API Error',
              message: error.message,
              statusCode: error.statusCode,
            }, null, 2),
          },
        ],
      };
    }

    throw error;
  }
});

const player = new RadioPlayer();

// nts_status 用: Icecast 現在曲のキャッシュ（連続呼び出しでストリームに張り付かないよう 15 秒 TTL）
let nowPlayingCache: { url: string; at: number; meta: IcecastMetadata | null } | null = null;

async function getNowPlaying(url: string): Promise<IcecastMetadata | null> {
  // live Icecast ストリームのみ対象（HLS や外部 URL は StreamTitle を持たない）
  if (!url.includes('ntslive.net')) return null;
  if (nowPlayingCache && nowPlayingCache.url === url && Date.now() - nowPlayingCache.at < 15_000) {
    return nowPlayingCache.meta;
  }
  const meta = await fetchIcecastMetadata(url, 10_000);
  nowPlayingCache = { url, at: Date.now(), meta };
  return meta;
}

// MCP サーバ終了時に孤児 ffplay を残さない
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(sig, () => {
    player.dispose();
    process.exit(0);
  });
}
process.on('exit', () => player.dispose());

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('NTS Radio MCP server running on stdio');
}

main().catch((error) => {
  console.error('Server error:', error);
  process.exit(1);
});