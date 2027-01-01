import { sanitizeRelPath, sanitizeFilename } from './ampClient.mjs';

function seedSeries(points, baseCpu, baseMemGb, maxMemGb, basePlayers, maxPlayers, netBase, status) {
  const now = Date.now();
  const stepMs = 60 * 1000;
  const out = [];
  for (let i = points - 1; i >= 0; i -= 1) {
    const wave = Math.sin(i * 0.14) * 0.5 + Math.cos(i * 0.05) * 0.5;
    const jitter = ((i * 37) % 11 - 5) * 0.4;
    const running = status === 'running' || (status === 'starting' && i < 3);
    const cpu = running ? Math.max(2, Math.min(96, +(baseCpu + wave * 12 + jitter).toFixed(1))) : 0.4;
    const memGb = running ? Math.max(0.4, Math.min(maxMemGb, +(baseMemGb + wave * 0.6 + jitter * 0.05).toFixed(2))) : 0.15;
    const players = running ? Math.max(0, Math.min(maxPlayers, Math.round(basePlayers + wave * (maxPlayers * 0.18)))) : 0;
    const netIn = running ? Math.max(12, Math.round(netBase * (0.7 + (wave + 1) * 0.35))) : 0;
    const netOut = running ? Math.max(18, Math.round(netBase * 1.45 * (0.7 + (wave + 1) * 0.35))) : 0;
    out.push({
      ts: now - i * stepMs,
      cpu,
      memGb,
      players,
      netIn,
      netOut,
      status: running ? 'running' : status,
    });
  }
  return out;
}

function makeFileNode(type, content = '', modifiedAt = null) {
  const m = modifiedAt || new Date(Date.now() - Math.floor(Math.random() * 86400000 * 4)).toISOString();
  if (type === 'dir') {
    return { type: 'dir', children: {}, modifiedAt: m };
  }
  return { type: 'file', content, modifiedAt: m };
}

function buildInitialDemoData() {
  const now = Date.now();
  const instances = [
    {
      id: 'inst-mc-paper',
      name: 'Survival Realm — Paper 1.21',
      instanceName: 'MinecraftPaper01',
      module: 'Minecraft',
      target: 'node-alpha.local',
      endpoint: 'play.example.gg:25565',
      port: 25565,
      status: 'running',
      running: true,
      cpuPercent: 42.6,
      memoryUsedMb: 9420,
      memoryTotalMb: 16384,
      memoryPercent: 57.5,
      diskUsedGb: 38.4,
      diskTotalGb: 100,
      playersOnline: 18,
      playersMax: 40,
      tps: 19.8,
      netInKbps: 384,
      netOutKbps: 692,
      uptimeSeconds: 412830,
      version: '1.21.4-paper-182',
      lastRestart: new Date(now - 412830000).toISOString(),
      restarts24h: 0,
      events: [
        { ts: new Date(now - 3600 * 1000 * 2).toISOString(), type: 'backup', message: 'Scheduled world backup completed (1.42 GB)' },
        { ts: new Date(now - 3600 * 1000 * 9).toISOString(), type: 'config', message: 'alex.editor updated server.properties' },
        { ts: new Date(now - 3600 * 1000 * 114).toISOString(), type: 'start', message: 'Instance booted cleanly in 14.2s' },
      ],
      console: [
        { ts: new Date(now - 62000).toISOString(), source: 'Server', level: 'info', message: '[INFO]: Preparing spawn area: 100%' },
        { ts: new Date(now - 48000).toISOString(), source: 'Server', level: 'info', message: '[INFO]: Done (14.219s)! For help, type "help"' },
        { ts: new Date(now - 31000).toISOString(), source: 'Netty', level: 'info', message: '[INFO]: UUID of player NovaCraft is 89fa-33c1' },
        { ts: new Date(now - 24000).toISOString(), source: 'Server', level: 'info', message: '[INFO]: NovaCraft joined the game (18/40)' },
        { ts: new Date(now - 11000).toISOString(), source: 'Spark', level: 'warn', message: '[WARN]: Tick duration spiked to 56ms during chunk generation' },
      ],
      files: {
        'server.properties': makeFileNode('file', [
          '# Minecraft server properties (managed by AMP)',
          'motd=\\u00a7bAMP Survival Realm \\u00a77| Paper 1.21',
          'server-port=25565',
          'max-players=40',
          'difficulty=normal',
          'gamemode=survival',
          'view-distance=10',
          'simulation-distance=8',
          'allow-flight=false',
          'white-list=false',
          'online-mode=true',
          'pvp=true',
          'spawn-protection=16',
          'level-name=world',
          'enable-rcon=false',
          'enforce-secure-profile=true',
        ].join('\n')),
        'bukkit.yml': makeFileNode('file', [
          'settings:',
          '  allow-end: true',
          '  warn-on-overload: true',
          '  permissions-file: permissions.yml',
          '  update-folder: update',
          '  plugin-profiling: false',
          'spawn-limits:',
          '  monsters: 70',
          '  animals: 10',
          '  water-animals: 5',
          'ticks-per:',
          '  animal-spawns: 400',
          '  monster-spawns: 1',
          '  autosave: 6000',
        ].join('\n')),
        'ops.json': makeFileNode('file', JSON.stringify([
          { uuid: '89fa-33c1-0001', name: 'ServerAdmin', level: 4, bypassesPlayerLimit: true },
          { uuid: '14bd-88e2-0002', name: 'AlexRivera', level: 3, bypassesPlayerLimit: false },
        ], null, 2)),
        'plugins': makeFileNode('dir'),
        'logs': makeFileNode('dir'),
      },
    },
    {
      id: 'inst-valheim',
      name: 'Valheim Nordic Dedicated',
      instanceName: 'Valheim01',
      module: 'Valheim',
      target: 'node-alpha.local',
      endpoint: 'valheim.example.gg:2456',
      port: 2456,
      status: 'running',
      running: true,
      cpuPercent: 28.4,
      memoryUsedMb: 5120,
      memoryTotalMb: 12288,
      memoryPercent: 41.7,
      diskUsedGb: 18.2,
      diskTotalGb: 60,
      playersOnline: 7,
      playersMax: 10,
      tps: 20.0,
      netInKbps: 165,
      netOutKbps: 290,
      uptimeSeconds: 189400,
      version: '0.219.16-bepinex',
      lastRestart: new Date(now - 189400000).toISOString(),
      restarts24h: 1,
      events: [
        { ts: new Date(now - 3600 * 1000 * 18).toISOString(), type: 'restart', message: 'Automated daily maintenance restart' },
        { ts: new Date(now - 3600 * 1000 * 4).toISOString(), type: 'backup', message: 'World snapshot Midgard_01 saved (680 MB)' },
      ],
      console: [
        { ts: new Date(now - 45000).toISOString(), source: 'Unity', level: 'info', message: 'Game server connected' },
        { ts: new Date(now - 22000).toISOString(), source: 'ZNet', level: 'info', message: 'Connections 7 ZDOs:184920 sent:42 recv:18' },
        { ts: new Date(now - 9000).toISOString(), source: 'World', level: 'info', message: 'World saved (384.21 ms)' },
      ],
      files: {
        'start_server.sh': makeFileNode('file', '#!/bin/bash\nexport templdpath=$LD_LIBRARY_PATH\n./valheim_server.x86_64 -name "Nordic Haven" -port 2456 -world "Midgard" -public 1 -saveinterval 1800\n'),
        'adminlist.txt': makeFileNode('file', '// List admin player IDs one per line\n76561198012345678\n'),
        'permittedlist.txt': makeFileNode('file', '// Whitelisted player IDs\n'),
        'BepInEx': makeFileNode('dir'),
      },
    },
    {
      id: 'inst-palworld',
      name: 'Palworld Co-Op Frontier',
      instanceName: 'Palworld01',
      module: 'Palworld',
      target: 'node-beta.local',
      endpoint: 'pal.example.gg:8211',
      port: 8211,
      status: 'running',
      running: true,
      cpuPercent: 68.2,
      memoryUsedMb: 19456,
      memoryTotalMb: 24576,
      memoryPercent: 79.2,
      diskUsedGb: 26.8,
      diskTotalGb: 80,
      playersOnline: 14,
      playersMax: 32,
      tps: 18.4,
      netInKbps: 512,
      netOutKbps: 940,
      uptimeSeconds: 74200,
      version: '0.4.12-steam',
      lastRestart: new Date(now - 74200000).toISOString(),
      restarts24h: 2,
      events: [
        { ts: new Date(now - 3600 * 1000 * 1).toISOString(), type: 'warn', message: 'Memory usage crossed 75% threshold' },
        { ts: new Date(now - 3600 * 1000 * 20).toISOString(), type: 'restart', message: 'Restart triggered after config tuning' },
      ],
      console: [
        { ts: new Date(now - 55000).toISOString(), source: 'PalServer', level: 'info', message: 'Server FPS: 58.2 | Active Players: 14/32' },
        { ts: new Date(now - 18000).toISOString(), source: 'Memory', level: 'warn', message: 'RSS reached 19.0 GB / 24.0 GB limit' },
      ],
      files: {
        'PalWorldSettings.ini': makeFileNode('file', '[/Script/Pal.PalGameWorldSettings]\nOptionSettings=(Difficulty=None,DayTimeSpeedRate=1.000000,NightTimeSpeedRate=1.000000,ExpRate=1.500000,PalCaptureRate=1.200000,ServerPlayerMaxNum=32,ServerName="Frontier Co-Op",ServerPort=8211,PublicIP="pal.example.gg",RCONEnabled=True,RCONPort=25575)\n'),
        'DefaultPalWorldSettings.ini': makeFileNode('file', '; Reference defaults — edit PalWorldSettings.ini instead\n'),
        'Saved': makeFileNode('dir'),
      },
    },
    {
      id: 'inst-cs2',
      name: 'CS2 Competitive Arena',
      instanceName: 'CS2Arena01',
      module: 'Counter-Strike 2',
      target: 'node-beta.local',
      endpoint: 'cs2.example.gg:27015',
      port: 27015,
      status: 'running',
      running: true,
      cpuPercent: 34.1,
      memoryUsedMb: 4096,
      memoryTotalMb: 8192,
      memoryPercent: 50.0,
      diskUsedGb: 52.6,
      diskTotalGb: 90,
      playersOnline: 10,
      playersMax: 12,
      tps: 64.0,
      netInKbps: 295,
      netOutKbps: 610,
      uptimeSeconds: 298000,
      version: '1.40.6-src2',
      lastRestart: new Date(now - 298000000).toISOString(),
      restarts24h: 0,
      events: [
        { ts: new Date(now - 3600 * 1000 * 6).toISOString(), type: 'update', message: 'SteamCMD checked — already up to date' },
      ],
      console: [
        { ts: new Date(now - 40000).toISOString(), source: 'SRCDS', level: 'info', message: 'Map loaded: de_mirage | 10/12 players connected' },
        { ts: new Date(now - 12000).toISOString(), source: 'Match', level: 'info', message: 'Round 14 started — CT 7 : 6 T' },
      ],
      files: {
        'server.cfg': makeFileNode('file', 'hostname "AMP Competitive Arena"\nsv_lan 0\nsv_maxrate 0\nmp_maxrounds 24\nmp_overtime_enable 1\nmp_autoteambalance 0\n'),
        'mapcycle.txt': makeFileNode('file', 'de_mirage\nde_inferno\nde_ancient\nde_anubis\nde_nuke\n'),
        'cfg': makeFileNode('dir'),
      },
    },
    {
      id: 'inst-terraria',
      name: 'Terraria Calamity Mod',
      instanceName: 'Terraria01',
      module: 'tModLoader',
      target: 'node-alpha.local',
      endpoint: 'terraria.example.gg:7777',
      port: 7777,
      status: 'stopped',
      running: false,
      cpuPercent: 0.2,
      memoryUsedMb: 128,
      memoryTotalMb: 6144,
      memoryPercent: 2.1,
      diskUsedGb: 8.9,
      diskTotalGb: 40,
      playersOnline: 0,
      playersMax: 16,
      tps: 0,
      netInKbps: 0,
      netOutKbps: 0,
      uptimeSeconds: 0,
      version: '2025.01-tmod',
      lastRestart: new Date(now - 3600 * 1000 * 32).toISOString(),
      restarts24h: 0,
      events: [
        { ts: new Date(now - 3600 * 1000 * 11).toISOString(), type: 'stop', message: 'Instance stopped cleanly by admin' },
      ],
      console: [
        { ts: new Date(now - 3600 * 1000 * 11).toISOString(), source: 'tMod', level: 'info', message: 'Saving world data... Done.' },
        { ts: new Date(now - 3600 * 1000 * 11 + 2000).toISOString(), source: 'tMod', level: 'info', message: 'Server stopped gracefully.' },
      ],
      files: {
        'serverconfig.txt': makeFileNode('file', 'world=/amp/worlds/CalamityPrime.wld\nautocreate=3\nworldname=CalamityPrime\ndifficulty=2\nmaxplayers=16\nport=7777\n'),
        'banlist.txt': makeFileNode('file', '# Banned players\n'),
        'Mods': makeFileNode('dir'),
      },
    },
    {
      id: 'inst-factorio',
      name: 'Factorio Space Age',
      instanceName: 'Factorio01',
      module: 'Factorio',
      target: 'node-gamma.local',
      endpoint: 'factory.example.gg:34197',
      port: 34197,
      status: 'starting',
      running: true,
      cpuPercent: 54.0,
      memoryUsedMb: 3840,
      memoryTotalMb: 8192,
      memoryPercent: 46.9,
      diskUsedGb: 14.3,
      diskTotalGb: 50,
      playersOnline: 2,
      playersMax: 24,
      tps: 59.6,
      netInKbps: 92,
      netOutKbps: 148,
      uptimeSeconds: 185,
      version: '2.0.32-space',
      lastRestart: new Date(now - 185000).toISOString(),
      restarts24h: 3,
      events: [
        { ts: new Date(now - 185000).toISOString(), type: 'start', message: 'Warming up megabase save file (118 MB)' },
        { ts: new Date(now - 3600 * 1000 * 5).toISOString(), type: 'update', message: 'Updated Factorio from 2.0.30 to 2.0.32' },
      ],
      console: [
        { ts: new Date(now - 28000).toISOString(), source: 'Factorio', level: 'info', message: 'Loading map /amp/saves/vulcanus-main.zip: 118 MB' },
        { ts: new Date(now - 10000).toISOString(), source: 'Factorio', level: 'info', message: 'Hosting game at IP ADDR:({0.0.0.0:34197})' },
      ],
      files: {
        'server-settings.json': makeFileNode('file', JSON.stringify({
          name: 'AMP Space Age Factory',
          description: 'High-UPS cooperative Space Age server',
          max_players: 24,
          visibility: { public: false, lan: true },
          autosave_interval: 10,
          autosave_slots: 5,
          non_blocking_saving: true,
        }, null, 2)),
        'server-adminlist.json': makeFileNode('file', JSON.stringify(['ServerAdmin', 'SamPatel'], null, 2)),
        'saves': makeFileNode('dir'),
      },
    },
  ];

  // Populate nested directories so file browsing feels real and deep
  instances[0].files.plugins.children['EssentialsX'] = makeFileNode('dir');
  instances[0].files.plugins.children['EssentialsX'].children['config.yml'] = makeFileNode(
    'file',
    '# EssentialsX main configuration\nops-name-color: "4"\nnickname-prefix: "~"\nteleport-cooldown: 5\nstarting-balance: 250\n'
  );
  instances[0].files.plugins.children['spark-config.json'] = makeFileNode(
    'file',
    JSON.stringify({ backgroundProfiler: true, viewerUrl: 'https://spark.lucko.me/', tickMonitor: true }, null, 2)
  );
  instances[0].files.logs.children['latest.log'] = makeFileNode(
    'file',
    '[02:10:01 INFO]: Starting minecraft server version 1.21.4\n[02:10:04 INFO]: Loading properties\n[02:10:15 INFO]: Done (14.219s)! For help, type "help"\n[02:12:41 INFO]: NovaCraft joined the game\n'
  );
  instances[1].files.BepInEx.children['BepInEx.cfg'] = makeFileNode('file', '[Logging.Console]\nEnabled = true\nLogLevels = Fatal, Error, Warning, Info\n');
  instances[2].files.Saved.children['BackupManifest.json'] = makeFileNode('file', JSON.stringify({ lastBackup: new Date(now - 7200000).toISOString(), retentionDays: 14 }, null, 2));
  instances[3].files.cfg.children['gamemode_competitive.cfg'] = makeFileNode('file', 'mp_roundtime_defuse 1.92\nmp_freezetime 15\nmp_startmoney 800\n');
  instances[4].files.Mods.children['enabled.json'] = makeFileNode('file', JSON.stringify(['CalamityMod', 'CalamityModMusic', 'RecipeBrowser', 'BossChecklist'], null, 2));
  instances[5].files.saves.children['manifest.txt'] = makeFileNode('file', 'vulcanus-main.zip (118 MB)\nauros-backup.zip (114 MB)\n');

  const history = {};
  for (const inst of instances) {
    history[inst.id] = seedSeries(
      180,
      inst.cpuPercent,
      inst.memoryUsedMb / 1024,
      inst.memoryTotalMb / 1024,
      inst.playersOnline,
      inst.playersMax,
      Math.max(40, inst.netInKbps),
      inst.status
    );
  }

  return { instances, history };
}

class DemoProvider {
  constructor() {
    const seeded = buildInitialDemoData();
    this.instances = seeded.instances;
    this.history = seeded.history;
    this.lastTick = Date.now();
  }

  tick() {
    const now = Date.now();
    if (now - this.lastTick < 3500) return;
    this.lastTick = now;

    for (const inst of this.instances) {
      if (inst.status === 'starting' && inst.uptimeSeconds > 195) {
        inst.status = 'running';
        inst.events.unshift({ ts: new Date(now).toISOString(), type: 'start', message: 'Startup complete — instance is online' });
        inst.console.push({ ts: new Date(now).toISOString(), source: inst.module, level: 'info', message: 'Server ready and accepting connections.' });
      }
      if (inst.status === 'running') {
        inst.uptimeSeconds += 4;
        const cpuDelta = (Math.random() - 0.48) * 6;
        inst.cpuPercent = +Math.max(3.5, Math.min(96, inst.cpuPercent + cpuDelta)).toFixed(1);
        const memDelta = (Math.random() - 0.49) * 180;
        inst.memoryUsedMb = Math.round(Math.max(512, Math.min(inst.memoryTotalMb * 0.96, inst.memoryUsedMb + memDelta)));
        inst.memoryPercent = +((inst.memoryUsedMb / inst.memoryTotalMb) * 100).toFixed(1);
        if (Math.random() < 0.25) {
          const pDelta = Math.random() < 0.5 ? 1 : -1;
          inst.playersOnline = Math.max(0, Math.min(inst.playersMax, inst.playersOnline + pDelta));
        }
        inst.netInKbps = Math.max(15, Math.round(inst.netInKbps + (Math.random() - 0.5) * 45));
        inst.netOutKbps = Math.max(25, Math.round(inst.netOutKbps + (Math.random() - 0.5) * 75));
      } else if (inst.status === 'stopped') {
        inst.cpuPercent = 0.2;
        inst.playersOnline = 0;
        inst.netInKbps = 0;
        inst.netOutKbps = 0;
        inst.uptimeSeconds = 0;
      }

      const arr = this.history[inst.id] || [];
      arr.push({
        ts: now,
        cpu: inst.cpuPercent,
        memGb: +(inst.memoryUsedMb / 1024).toFixed(2),
        players: inst.playersOnline,
        netIn: inst.netInKbps,
        netOut: inst.netOutKbps,
        status: inst.status,
      });
      if (arr.length > 240) arr.shift();
      this.history[inst.id] = arr;
    }
  }

  getInstances() {
    this.tick();
    return this.instances.map(({ files, console, ...rest }) => ({
      ...rest,
      events: rest.events.slice(0, 8),
    }));
  }

  getInstance(id) {
    this.tick();
    return this.instances.find((i) => i.id === id) || null;
  }

  getHistory(id) {
    this.tick();
    return this.history[id] || [];
  }

  powerAction(id, action, actor) {
    const inst = this.instances.find((i) => i.id === id);
    if (!inst) throw new Error('Instance not found.');
    const now = new Date().toISOString();

    if (action === 'start') {
      inst.status = 'running';
      inst.running = true;
      inst.uptimeSeconds = 12;
      inst.cpuPercent = 24.5;
      inst.memoryUsedMb = Math.max(1024, Math.round(inst.memoryTotalMb * 0.28));
      inst.memoryPercent = +((inst.memoryUsedMb / inst.memoryTotalMb) * 100).toFixed(1);
      inst.tps = inst.module === 'Counter-Strike 2' ? 64 : 20;
      inst.lastRestart = now;
      inst.console.push({ ts: now, source: 'AMP', level: 'info', message: `Start requested by ${actor}. Instance online.` });
      inst.events.unshift({ ts: now, type: 'start', message: `${actor} started the instance` });
    } else if (action === 'stop') {
      inst.status = 'stopped';
      inst.running = false;
      inst.uptimeSeconds = 0;
      inst.cpuPercent = 0.2;
      inst.memoryUsedMb = 128;
      inst.memoryPercent = +((inst.memoryUsedMb / inst.memoryTotalMb) * 100).toFixed(1);
      inst.playersOnline = 0;
      inst.tps = 0;
      inst.netInKbps = 0;
      inst.netOutKbps = 0;
      inst.console.push({ ts: now, source: 'AMP', level: 'warn', message: `Stop requested by ${actor}. Instance stopped gracefully.` });
      inst.events.unshift({ ts: now, type: 'stop', message: `${actor} stopped the instance` });
    } else if (action === 'restart') {
      inst.status = 'running';
      inst.running = true;
      inst.uptimeSeconds = 4;
      inst.restarts24h = (inst.restarts24h || 0) + 1;
      inst.lastRestart = now;
      inst.console.push({ ts: now, source: 'AMP', level: 'warn', message: `Restart requested by ${actor}. Process recycled.` });
      inst.events.unshift({ ts: now, type: 'restart', message: `${actor} restarted the instance` });
    } else {
      throw new Error(`Unsupported power action: ${action}`);
    }

    if (inst.events.length > 25) inst.events.length = 25;
    if (inst.console.length > 120) inst.console.splice(0, inst.console.length - 120);
    return { ok: true, status: inst.status };
  }

  getConsole(id) {
    const inst = this.instances.find((i) => i.id === id);
    if (!inst) throw new Error('Instance not found.');
    return inst.console.slice(-80);
  }

  sendConsole(id, message, actor) {
    const inst = this.instances.find((i) => i.id === id);
    if (!inst) throw new Error('Instance not found.');
    const clean = String(message || '').trim().slice(0, 400);
    if (!clean) throw new Error('Command cannot be empty.');
    const now = new Date().toISOString();
    inst.console.push({ ts: now, source: actor, level: 'cmd', message: `> ${clean}` });
    if (!inst.running) {
      inst.console.push({ ts: now, source: 'AMP', level: 'warn', message: 'Instance is stopped; command queued for reference only.' });
    } else if (/^status|tps|list|players/i.test(clean)) {
      inst.console.push({
        ts: now,
        source: inst.module,
        level: 'info',
        message: `Online: ${inst.playersOnline}/${inst.playersMax} | CPU: ${inst.cpuPercent}% | RAM: ${inst.memoryUsedMb} MB | TPS: ${inst.tps}`,
      });
    } else if (/^say\s+/i.test(clean)) {
      inst.console.push({ ts: now, source: 'Server', level: 'info', message: `[Broadcast] ${clean.slice(4)}` });
    } else {
      inst.console.push({ ts: now, source: inst.module, level: 'info', message: `Executed command: "${clean}"` });
    }
    if (inst.console.length > 120) inst.console.splice(0, inst.console.length - 120);
    return { ok: true };
  }

  _resolveDir(inst, relDir) {
    const clean = sanitizeRelPath(relDir);
    if (!clean) return { children: inst.files };
    const parts = clean.split('/');
    let node = { type: 'dir', children: inst.files };
    for (const part of parts) {
      const next = node.children?.[part];
      if (!next || next.type !== 'dir') {
        throw new Error(`Directory not found: ${clean}`);
      }
      node = next;
    }
    return node;
  }

  _resolveParent(inst, relPath) {
    const clean = sanitizeRelPath(relPath);
    if (!clean) throw new Error('Path is required.');
    const parts = clean.split('/');
    const name = parts.pop();
    const dirPath = parts.join('/');
    const parent = this._resolveDir(inst, dirPath);
    return { parent, name, clean };
  }

  listDirectory(id, relDir = '') {
    const inst = this.instances.find((i) => i.id === id);
    if (!inst) throw new Error('Instance not found.');
    const clean = sanitizeRelPath(relDir);
    const dirNode = this._resolveDir(inst, clean);
    return Object.entries(dirNode.children || {})
      .map(([name, node]) => ({
        name,
        path: clean ? `${clean}/${name}` : name,
        isDirectory: node.type === 'dir',
        size: node.type === 'dir' ? Object.keys(node.children || {}).length : Buffer.byteLength(node.content || '', 'utf8'),
        modifiedAt: node.modifiedAt,
      }))
      .sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
  }

  readFile(id, filePath) {
    const inst = this.instances.find((i) => i.id === id);
    if (!inst) throw new Error('Instance not found.');
    const { parent, name, clean } = this._resolveParent(inst, filePath);
    const node = parent.children?.[name];
    if (!node || node.type !== 'file') throw new Error(`File not found: ${clean}`);
    return {
      path: clean,
      content: node.content,
      size: Buffer.byteLength(node.content, 'utf8'),
      modifiedAt: node.modifiedAt,
    };
  }

  writeFile(id, filePath, content, actor) {
    const inst = this.instances.find((i) => i.id === id);
    if (!inst) throw new Error('Instance not found.');
    const { parent, name, clean } = this._resolveParent(inst, filePath);
    const existing = parent.children?.[name];
    if (existing && existing.type === 'dir') {
      throw new Error('Cannot overwrite a directory with a file.');
    }
    const text = String(content ?? '');
    if (Buffer.byteLength(text, 'utf8') > 2 * 1024 * 1024) {
      throw new Error('File exceeds 2 MB editing limit.');
    }
    const now = new Date().toISOString();
    parent.children[name] = { type: 'file', content: text, modifiedAt: now };
    inst.events.unshift({ ts: now, type: 'config', message: `${actor} saved ${clean}` });
    if (inst.events.length > 25) inst.events.length = 25;
    return { ok: true, path: clean, size: Buffer.byteLength(text, 'utf8'), modifiedAt: now };
  }

  createDirectory(id, dirPath) {
    const inst = this.instances.find((i) => i.id === id);
    if (!inst) throw new Error('Instance not found.');
    const { parent, name, clean } = this._resolveParent(inst, dirPath);
    if (parent.children?.[name]) {
      throw new Error('A file or folder with that name already exists.');
    }
    parent.children[name] = makeFileNode('dir', '', new Date().toISOString());
    return { ok: true, path: clean };
  }

  deleteEntry(id, targetPath) {
    const inst = this.instances.find((i) => i.id === id);
    if (!inst) throw new Error('Instance not found.');
    const { parent, name } = this._resolveParent(inst, targetPath);
    if (!parent.children?.[name]) {
      throw new Error('File or folder not found.');
    }
    delete parent.children[name];
    return { ok: true };
  }

  renameEntry(id, oldPath, newName) {
    const inst = this.instances.find((i) => i.id === id);
    if (!inst) throw new Error('Instance not found.');
    const cleanNew = sanitizeFilename(newName);
    const { parent, name } = this._resolveParent(inst, oldPath);
    const node = parent.children?.[name];
    if (!node) throw new Error('File or folder not found.');
    if (parent.children[cleanNew]) throw new Error('Destination name already exists.');
    node.modifiedAt = new Date().toISOString();
    parent.children[cleanNew] = node;
    delete parent.children[name];
    return { ok: true, name: cleanNew };
  }
}

export const demoProvider = new DemoProvider();
