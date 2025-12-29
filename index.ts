import 'dotenv/config';
import {
  Client,
  GatewayIntentBits,
  Partials,
  EmbedBuilder,
  Collection,
  Guild,
  GuildMember,
  Invite,
  GuildScheduledEventEntityType,
  GuildScheduledEventPrivacyLevel,
  PermissionsBitField,
  TextChannel,
  ChannelType,
  VoiceChannel,
  AttachmentBuilder
} from 'discord.js';
import { setTimeout as delay } from 'node:timers/promises';
import { request } from 'undici';
import { createWelcomeImage } from './createWelcomeImage.js';

// ---------- Env ----------
const DISCORD_TOKEN = process.env.DISCORD_TOKEN || process.env.BOT_TOKEN;
const API_URL =
  process.env.AVERNI_API_URL ??
  'https://wexbflzpwahpikkihioq.supabase.co/functions/v1/get-content-progress';
const API_KEY = process.env.AVERNI_API_KEY; // Supabase Function x-api-key
const DEBUG_API = process.env.DEBUG_API === '1';

if (!DISCORD_TOKEN) {
  console.error('Missing DISCORD_TOKEN (or BOT_TOKEN) in environment!');
  process.exit(1);
}
if (!API_URL) {
  console.error('Missing AVERNI_API_URL in environment!');
  process.exit(1);
}

// ---------- Invite-based Auto Role Config ----------
const BLOCKED_WELCOME_INVITE = 'jmY6C9mXf8';

const INVITE_ROLE_MAP: Record<string, string> = {
  // jmY6C9mXf8 -> auto-assign role 1359645049729712148
  [BLOCKED_WELCOME_INVITE]: '1359645049729712148'
};

// Cache: guildId -> (inviteCode -> uses)
const inviteUses = new Map<string, Collection<string, number>>();

async function cacheGuildInvites(guild: Guild) {
  try {
    const invites = await guild.invites.fetch();
    const uses = new Collection<string, number>();

    invites.forEach((invite: Invite) => {
      uses.set(invite.code, invite.uses ?? 0);
    });

    inviteUses.set(guild.id, uses);
    console.log(`[Invites] Cached invites for ${guild.name}`);
  } catch (error) {
    console.error(`[Invites] Failed to fetch invites for ${guild.name}:`, error);
  }
}

// ---------- Party Finder Config (Avernus PF) ----------

type PFRole = 'tank' | 'healer' | 'dps';

interface PFRoleConfig {
  emoji: string;            // Emoji used for reactions (custom or unicode)
  label: string;            // Friendly label for the role
  id?: string | null;       // Parsed from custom emoji for matching reactions
  name?: string | null;     // Parsed from custom emoji for matching reactions
}

// These are your real custom emojis; keep or change as needed.
const PF_ROLE_REACTIONS: Record<PFRole, PFRoleConfig> = {
  tank: {
    emoji: '<:Tank:1352914872358404116>',
    label: 'Tank'
  },
  healer: {
    emoji: '<:Healer:1352914870722367539>',
    label: 'Healer'
  },
  dps: {
    emoji: '<:DPS:1352914867958579220>',
    label: 'DPS'
  }
};

// Parse custom emoji strings so we can match reactions by id/name
for (const cfg of Object.values(PF_ROLE_REACTIONS)) {
  const match = cfg.emoji.match(/^<a?:(\w+):(\d+)>$/);
  if (match) {
    cfg.name = match[1];
    cfg.id = match[2];
  } else {
    // Probably a unicode emoji
    cfg.name = cfg.emoji;
    cfg.id = null;
  }
}

// PF image from .env (or placeholder)
const PF_EMBED_IMAGE =
  process.env.AVERNUS_PF_IMAGE_URL ??
  'https://REPLACE_WITH_YOUR_AVERNUS_PF_IMAGE_URL';

// ---------- Event Reaction Config ----------
const PF_EVENT_EMOJI = '📅'; // Change to custom emoji if you want

let PF_EVENT_EMOJI_ID: string | null = null;
let PF_EVENT_EMOJI_NAME: string | null = null;

{
  // Parse custom emoji format <:Name:ID>
  const match = PF_EVENT_EMOJI.match(/^<a?:(\w+):(\d+)>$/);
  if (match) {
    PF_EVENT_EMOJI_NAME = match[1];
    PF_EVENT_EMOJI_ID = match[2];
  } else {
    // Unicode emoji
    PF_EVENT_EMOJI_NAME = PF_EVENT_EMOJI;
    PF_EVENT_EMOJI_ID = null;
  }
}

function isEventReaction(reaction: any): boolean {
  const emojiId = reaction.emoji?.id ?? null;
  const emojiName = reaction.emoji?.name ?? null;

  if (PF_EVENT_EMOJI_ID && emojiId) return emojiId === PF_EVENT_EMOJI_ID;
  if (!PF_EVENT_EMOJI_ID && emojiName) return emojiName === PF_EVENT_EMOJI_NAME;

  return false;
}

interface PFState {
  guildId: string;
  channelId: string;
  title: string;
  createdById: string;
  participants: Map<string, PFRole>; // userId -> role
  eventTimestamp: number | null;     // unix seconds parsed from <t:...:f>
  eventId?: string | null;           // scheduled event id once created
}

// messageId -> PFState
const partyFinders = new Map<string, PFState>();

function resolvePFRoleFromReaction(reaction: any): PFRole | null {
  const emojiId = reaction.emoji?.id ?? null;
  const emojiName = reaction.emoji?.name ?? null;

  for (const [role, cfg] of Object.entries(PF_ROLE_REACTIONS) as [
    PFRole,
    PFRoleConfig
  ][]) {
    // Custom emoji: match by ID
    if (cfg.id && emojiId && cfg.id === emojiId) return role;
    // Unicode emoji: match by name/char
    if (!cfg.id && emojiName && cfg.name === emojiName) return role;
  }

  return null;
}

function buildPFEmbed(state: PFState): EmbedBuilder {
  const tanks: string[] = [];
  const healers: string[] = [];
  const dps: string[] = [];

  for (const [userId, role] of state.participants.entries()) {
    const mention = `<@${userId}>`;
    if (role === 'tank') tanks.push(mention);
    else if (role === 'healer') healers.push(mention);
    else dps.push(mention);
  }

  const tankCfg = PF_ROLE_REACTIONS.tank;
  const healerCfg = PF_ROLE_REACTIONS.healer;
  const dpsCfg = PF_ROLE_REACTIONS.dps;

  const timeLine = state.eventTimestamp
    ? `**Time:** <t:${state.eventTimestamp}:f> • <t:${state.eventTimestamp}:R>`
    : '**Time:** *(no timestamp — cannot create event)*';

  return new EmbedBuilder()
    .setTitle(`Party Finder: ${state.title}`)
    .setDescription(
      [
        timeLine,
        '',
        'React with a role below to join.',
        `${tankCfg.emoji} Tank • ${healerCfg.emoji} Healer • ${dpsCfg.emoji} DPS`,
      ].join('\n')
    )
    .setColor(0x8b0000)
    .addFields(
      {
        name: `${tankCfg.emoji} Tanks`,
        value: tanks.length ? tanks.join('\n') : 'None yet',
        inline: true
      },
      {
        name: `${healerCfg.emoji} Healers`,
        value: healers.length ? healers.join('\n') : 'None yet',
        inline: true
      },
      {
        name: `${dpsCfg.emoji} DPS`,
        value: dps.length ? dps.join('\n') : 'None yet',
        inline: true
      }
    )
    .setImage(PF_EMBED_IMAGE) // big demon at the bottom
    .setFooter({ text: 'Avernus Party Finder \\m/' });
}

async function updatePFMessage(message: any, state: PFState) {
  const embed = buildPFEmbed(state);
  await message.edit({ embeds: [embed] });
}

// ---------- Discord Client ----------
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildInvites,
    GatewayIntentBits.GuildMessageReactions // needed for PF role reactions
  ],
  partials: [
    Partials.Channel,
    Partials.GuildMember,
    Partials.Message,
    Partials.Reaction
  ]
});

// ---------- Bot Logic ----------
// Ready & invite cache
client.on('ready', async () => {
  console.log(`Avernus Overlord is online as ${client.user?.tag}`);

  // Build initial invite cache
  for (const [, guild] of client.guilds.cache) {
    await cacheGuildInvites(guild);
  }

  console.log('[Invites] Initial invite cache built.');

  // Optional presence
  client.user?.setPresence({
    activities: [{ name: '!whoneeds Mount Rokkon', type: 0 }],
    status: 'online'
  });
});

// ---------- Invite Auto-Role Logic + Welcome Image ----------
client.on('guildMemberAdd', async (member: GuildMember) => {
  try {
    // Make sure we have something cached
    if (!inviteUses.has(member.guild.id)) {
      await cacheGuildInvites(member.guild);
    }

    const previous = inviteUses.get(member.guild.id) ?? new Collection<string, number>();
    const newInvites = await member.guild.invites.fetch();

    let usedInviteCode: string | null = null;

    newInvites.forEach(invite => {
      const prevUses = previous.get(invite.code) ?? 0;
      const currentUses = invite.uses ?? 0;

      if (currentUses > prevUses) {
        usedInviteCode = invite.code;
      }
    });

    // Refresh cache
    const updated = new Collection<string, number>();
    newInvites.forEach(invite => {
      updated.set(invite.code, invite.uses ?? 0);
    });
    inviteUses.set(member.guild.id, updated);

    // Auto-role assignment (unchanged behaviour)
    if (usedInviteCode) {
      const roleId = INVITE_ROLE_MAP[usedInviteCode];
      if (roleId) {
        const role = member.guild.roles.cache.get(roleId);
        if (!role) {
          console.warn(
            `[Invites] Configured role ${roleId} for invite ${usedInviteCode} not found in guild ${member.guild.id}.`
          );
        } else if (!member.roles.cache.has(role.id)) {
          await member.roles.add(role, `Joined using invite ${usedInviteCode}`);
          console.log(
            `[Invites] Assigned role ${role.id} to ${member.user.tag} (invite ${usedInviteCode}).`
          );
        }
      }
    }

    // Decide whether to show the welcome image:
    // Show it for ANY invite EXCEPT the blocked one.
    const shouldShowWelcome = usedInviteCode !== BLOCKED_WELCOME_INVITE;

    if (shouldShowWelcome) {
      const guild = member.guild;
      const WELCOME_CHANNEL_ID = "1363453779642552561"; // <-- put your channel ID here

      const channel =
        guild.channels.cache.get(WELCOME_CHANNEL_ID);

      if (!channel || !channel.isTextBased()) return;

      const buffer = await createWelcomeImage(member);
      const attachment = new AttachmentBuilder(buffer, {
        name: 'avernus-welcome.png'
      });

      const embed = new EmbedBuilder()
        .setImage('attachment://avernus-welcome.png')
        .setColor(0xff4500);

      await channel.send({
        content: `🔥 A new soul descends into **Avernus**… Welcome, ${member}!`,
        embeds: [embed],
        files: [attachment]
      });
    }
  } catch (error) {
    console.error(
      `[Invites] Error processing join for ${member.user.tag} in ${member.guild.id}:`,
      error
    );
  }
});

// Keep invite cache in sync
client.on('inviteCreate', invite => {
  const guildId = invite.guild?.id;
  if (!guildId) return;

  const guildCache = inviteUses.get(guildId) ?? new Collection<string, number>();
  guildCache.set(invite.code, invite.uses ?? 0);
  inviteUses.set(guildId, guildCache);

  console.log(
    `[Invites] Invite created in ${invite.guild?.name}: ${invite.code} (uses: ${invite.uses ?? 0})`
  );
});

client.on('inviteDelete', invite => {
  const guildId = invite.guild?.id;
  if (!guildId) return;

  const guildCache = inviteUses.get(guildId);
  if (!guildCache) return;

  guildCache.delete(invite.code);
  console.log(
    `[Invites] Invite deleted in ${invite.guild?.name}: ${invite.code}`
  );
});

// ---------- Parsing "!whoneeds ..." ----------
function parseWhoNeeds(contentLine: string): {
  contentName: string;
  pathNumber: number | null;
} {
  const beforeDash = contentLine.split(/\s-\s/i)[0].trim();
  const pathMatch = beforeDash.match(/\bp(\d+)\b/i);

  let pathNumber: number | null = null;
  let contentName = beforeDash;

  if (pathMatch) {
    pathNumber = Number(pathMatch[1]);
    contentName = beforeDash
      .replace(/\bp\d+\b/i, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  return { contentName, pathNumber };
}

// ---------- API Call ----------
type WhoNeedsResult =
  | { status: 200; users_needed: unknown[] }
  | { status: 400 | 401 | 403 | 404 | 422 | 500; message?: string };

async function queryWhoNeeds(
  contentName: string,
  pathNumber: number | null
): Promise<WhoNeedsResult> {
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const body: Record<string, unknown> = { content_name: contentName };
    if (pathNumber !== null) body.path_number = pathNumber;

    const res = await request(API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(API_KEY ? { 'x-api-key': API_KEY } : {})
      },
      body: JSON.stringify(body)
    });

    const status = res.statusCode;

    if (DEBUG_API) {
      console.log(`[API] Attempt ${attempt} -> status ${status}`);
    }

    if (status === 200) {
      const data = await res.body.json().catch(() => ({} as any));
      if (DEBUG_API) {
        const keys = data && typeof data === 'object' ? Object.keys(data) : [];
        console.log('[API] 200 OK keys:', keys);
      }
      return {
        status: 200,
        users_needed: Array.isArray((data as any).users_needed)
          ? (data as any).users_needed
          : []
      };
    }

    if ([400, 401, 403, 404, 422].includes(status)) {
      const text = await res.body.text().catch(() => '');
      return {
        status: status as 400 | 401 | 403 | 404 | 422,
        message: text || 'Request error.'
      };
    }

    if (status >= 500) {
      if (attempt < maxAttempts) {
        await delay(250 * attempt + Math.floor(Math.random() * 150));
        continue;
      } else {
        const text = await res.body.text().catch(() => '');
        return {
          status: 500,
          message: text || 'Server error.'
        };
      }
    }
  }

  return { status: 500, message: 'Unknown error after retries.' };
}

// ---------- Normalization & Rendering ----------
type NormalizedUser = {
  label: string;
};

function normalizeUsers(raw: unknown[]): NormalizedUser[] {
  return raw.map((entry, idx) => {
    if (entry && typeof entry === 'object') {
      const obj = entry as {
        username?: string;
        ffxiv_username?: string | null;
      };
      const label =
        obj.ffxiv_username || obj.username || `Member #${idx + 1}`;
      return { label };
    }
    return { label: `Member #${idx + 1}` };
  });
}

function formatListAsLines(list: NormalizedUser[]): string {
  if (!list.length) return 'Nobody. 🎉';
  return list.map(u => `• ${u.label}`).join('\n');
}

// ---------- !whoneeds Command ----------
client.on('messageCreate', async msg => {
  if (msg.author.bot) return;

  const content = msg.content.trim();
  if (!content.toLowerCase().startsWith('!whoneeds')) return;

  const rest = content.replace(/^!whoneeds\s+/i, '').trim();
  if (!rest) {
    await msg.reply(
      'Usage: `!whoneeds <content name> [p<number>]` — e.g. `!whoneeds Mount Rokkon p1` or `!whoneeds Sastasha`.'
    );
    return;
  }

  const { contentName, pathNumber } = parseWhoNeeds(rest);

  await msg.channel.sendTyping();

  try {
    const result = await queryWhoNeeds(contentName, pathNumber);

    if (result.status === 200) {
      const users = normalizeUsers(result.users_needed);
      const description = formatListAsLines(users);

      const embed = new EmbedBuilder()
        .setTitle(`Who still needs: ${contentName}${pathNumber ? ` (p${pathNumber})` : ''}`)
        .setDescription(description)
        .setColor(0xff6600);

      await msg.reply({ embeds: [embed] });
      return;
    }

    if (result.status === 400 || result.status === 422) {
      await msg.reply(
        result.message ||
          'I could not understand that request. Check the content name and try again.'
      );
      return;
    }

    if (result.status === 401) {
      await msg.reply(
        'Upstream said **401 Unauthorized** (missing/invalid API key). Set `AVERNI_API_KEY` in the host env.'
      );
      return;
    }

    if (result.status === 403) {
      await msg.reply(
        'Upstream refused with **403 Forbidden**. The Overlord is not allowed to see that.'
      );
      return;
    }

    if (result.status === 404) {
      await msg.reply(
        `I don’t recognise that content: **${contentName}**. Double-check the name/spelling.`
      );
      return;
    }

    await msg.reply(
      `Upstream error (${result.status}). ${result.message ?? ''}`.trim()
    );
  } catch (err) {
    console.error(err);
    await msg.reply(
      'Something blew up in the void. Try again in a moment.'
    );
  }
});

// ---------- !apf Command (Avernus Party Finder) ----------
client.on('messageCreate', async msg => {
  if (msg.author.bot) return;

  const content = msg.content.trim();
  const lower = content.toLowerCase();

  if (!lower.startsWith('!apf')) return;
  if (!msg.guild) {
    await msg.reply('This command can only be used in a server.');
    return;
  }

  const rest = content.replace(/^!apf\s*/i, '').trim();
  if (!rest) {
    await msg.reply(
      'Usage: `!apf <description with Discord timestamp>` — e.g. `!apf Mount Rokkon prog <t:1765116000:f>`.'
    );
    return;
  }

  // Look for a Discord timestamp like <t:1765116000:f>
  const tsMatch = rest.match(/<t:(\d+):[tTdDfFR]>/);
  if (!tsMatch) {
    await msg.reply(
      'Your PF description must include a Discord timestamp like `<t:1765116000:f>` so I can create an event.'
    );
    return;
  }

  const eventTimestamp = Number(tsMatch[1]);
  if (!Number.isFinite(eventTimestamp)) {
    await msg.reply('The Discord timestamp you provided is invalid.');
    return;
  }

  const state: PFState = {
    guildId: msg.guild.id,
    channelId: msg.channel.id,
    title: rest.replace(/<t:\d+:[tTdDfFR]>/g, '').trim(),
    createdById: msg.author.id,
    participants: new Map(),
    eventTimestamp,
    eventId: null
  };

  const embed = buildPFEmbed(state);
  const sent = await msg.channel.send({ embeds: [embed] });

  // Store PF state keyed by message ID
  partyFinders.set(sent.id, state);

  // React with role emojis (Tank / Healer / DPS)
  for (const cfg of Object.values(PF_ROLE_REACTIONS)) {
    try {
      await sent.react(cfg.emoji);
    } catch (err) {
      console.error('Failed to react with PF emoji', cfg.emoji, err);
    }
  }

  // React with the Event Creator emoji
  try {
    await sent.react(PF_EVENT_EMOJI);
  } catch (err) {
    console.error('Failed to react with PF event emoji', PF_EVENT_EMOJI, err);
  }

  // 🔥 Create a thread for this PF
  try {
    // Only text/announcement channels can have message threads
    if (
      sent.channel.type === ChannelType.GuildText ||
      sent.channel.type === ChannelType.GuildAnnouncement
    ) {
      await sent.startThread({
        name: state.title || `PF - ${msg.author.username}`,
        autoArchiveDuration: 1440 // 24 hours (in minutes)
      });
    }
  } catch (err) {
    console.error('Failed to create PF thread:', err);
  }

  // Delete the original command message if possible
  if (msg.deletable) {
    msg.delete().catch(err => {
      console.error('Failed to delete !apf command message:', err);
    });
  }
});

// ---------- Party Finder Reactions ----------
client.on('messageReactionAdd', async (reaction, user) => {
  if (user.bot) return;

  try {
    if (reaction.partial) {
      try {
        await reaction.fetch();
      } catch (err) {
        console.error('Failed to fetch partial reaction (add):', err);
        return;
      }
    }

    const message = reaction.message;
    if (!message.guild) return;

    const pfState = partyFinders.get(message.id);
    if (!pfState) return; // not one of our PF messages

    const guild = message.guild;
    const member = await guild.members.fetch(user.id).catch(() => null);
    if (!member) return;

    // First: handle "create event" reaction
    if (isEventReaction(reaction)) {
      const isOwner = guild.ownerId === user.id;
      const isAdmin = member.permissions.has(PermissionsBitField.Flags.Administrator);

      if (!isOwner && !isAdmin) {
        await message.channel.send(
          `<@${user.id}> you must be an administrator or the server owner to create events for this PF.`
        );
        await reaction.users.remove(user.id).catch(() => {});
        return;
      }

      if (!pfState.eventTimestamp) {
        await message.channel.send(
          'Cannot create an event for this PF because it has no valid Discord timestamp in its description.'
        );
        await reaction.users.remove(user.id).catch(() => {});
        return;
      }

      if (pfState.eventId) {
        await message.channel.send(
          `An event has already been created for this PF (event ID: \`${pfState.eventId}\`).`
        );
        await reaction.users.remove(user.id).catch(() => {});
        return;
      }

      const start = new Date(pfState.eventTimestamp * 1000);

      try {
        // Find the voice channel named "𝔭𝔞𝔯𝔱𝔶1"
        const voiceChannel = guild.channels.cache.find(
          ch => ch.type === ChannelType.GuildVoice && ch.name === '𝔭𝔞𝔯𝔱𝔶1'
        ) as VoiceChannel | undefined;

        if (!voiceChannel) {
          await message.channel.send(
            'I could not find the voice channel `𝔭𝔞𝔯𝔱𝔶1` to attach the event to.'
          );
          await reaction.users.remove(user.id).catch(() => {});
          return;
        }

        const event = await guild.scheduledEvents.create({
          name: pfState.title,
          scheduledStartTime: start,
          privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
          entityType: GuildScheduledEventEntityType.Voice,
          channel: voiceChannel.id,
          description: `Created from PF: ${message.url}`
          // No scheduledEndTime for voice events
        });

        pfState.eventId = event.id;

        await message.channel.send(
          `📅 Created FFXIV event **${event.name}** in ${voiceChannel.toString()} starting at <t:${pfState.eventTimestamp}:f>.`
        );
      } catch (err) {
        console.error('Failed to create scheduled event:', err);
        await message.channel.send(
          'Failed to create the scheduled event. Please check my permissions (I need **Manage Events**) and try again.'
        );
      }

      // Clean up their 📅 reaction so it looks like a button press
      await reaction.users.remove(user.id).catch(() => {});
      return;
    }

    // Otherwise: normal PF role logic
    const role = resolvePFRoleFromReaction(reaction);
    if (!role) return;

    // Set their role in state
    pfState.participants.set(user.id, role);

    // Remove other PF role reactions so they only have one
    for (const r of message.reactions.cache.values()) {
      const rRole = resolvePFRoleFromReaction(r);
      if (!rRole || rRole === role) continue;
      try {
        await r.users.remove(user.id);
      } catch {
        // Ignore missing permissions etc.
      }
    }

    await updatePFMessage(message, pfState);
  } catch (err) {
    console.error('Error in messageReactionAdd PF handler:', err);
  }
});

client.on('messageReactionRemove', async (reaction, user) => {
  if (user.bot) return;

  try {
    if (reaction.partial) {
      try {
        await reaction.fetch();
      } catch (err) {
        console.error('Failed to fetch partial reaction (remove):', err);
        return;
      }
    }

    const message = reaction.message;
    if (!message.guild) return;

    const pfState = partyFinders.get(message.id);
    if (!pfState) return;

    const role = resolvePFRoleFromReaction(reaction);
    if (!role) return;

    const current = pfState.participants.get(user.id);
    if (!current) return;

    // Check if the user still has any PF reaction left on this message
    let stillHasAny = false;
    for (const r of message.reactions.cache.values()) {
      const rRole = resolvePFRoleFromReaction(r);
      if (!rRole) continue;

      const users = await r.users.fetch();
      if (users.has(user.id)) {
        stillHasAny = true;
        break;
      }
    }

    if (!stillHasAny) {
      pfState.participants.delete(user.id);
      await updatePFMessage(message, pfState);
    }
  } catch (err) {
    console.error('Error in messageReactionRemove PF handler:', err);
  }
});

// ---------- Graceful shutdown ----------
process.on('SIGINT', () => {
  console.log('Shutting down…');
  client.destroy();
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('Shutting down…');
  client.destroy();
  process.exit(0);
});

// ---------- Login ----------
client.login(DISCORD_TOKEN);