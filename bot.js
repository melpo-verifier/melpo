//-Initial house keeping
Error.stackTraceLimit = 30; // (v8/chrome)Set stack limit to 5 to focus on performance over debug depth. - mat (changed to 30 since debug depth is most important - milo)
//-Varible Imports
const console_hooks = require("./util/console_hooks.js"); // Component : Console class hooking functionality -mat
const fs = require("node:fs"); // Library : Node js file system module.
const path = require("node:path"); // Library : Node js path module.
const { Client, IntentsBitField, Options, Partials, PermissionsBitField } = require("discord.js"); // Library : Discord.js library imports.
require("./util/env_manager.js").config(); // Component : .env parsing (invoking config callback for setup)
const { updateBotJoins, updateBotLeaves } = require("./js/tempconfigfuncs.js"); //
const {
	processLeaveMessages,
	cleanupVerificationData,
	getMessageIds,
	isBotKickInProgress,
} = require("./js/verificationHandler.js"); // Component : Verification handling wrapper.
const {
	ServerConfig,
	Verification,
	Instances,
	Application,
	Blacklist,
	PremiumSubscription,
	sequelize,
} = require("./dbObjects.js"); // Component : Common database objects.
const InviteManager = require("./js/dinvite.js"); // Component : Discord invites
const ErrorHandler = require("./js/ErrorHandling.js"); // Component : Error handling functionality(report to developer etc).
const RateLimitError = require("./js/RateLimitHandling.js"); // Component : Rate limit error wrapper.
const CommandLoader = require("./js/CommandLoader.js"); // Component : Command loader.
// const MemoryManager = require("./js/MemoryManager.js"); //
const { ClusterClient, getInfo } = require("discord-hybrid-sharding"); // Library : Discord sharding parts.
const { Op } = require("sequelize");
const Sentry = require("@sentry/node");
const { isPremiumServer } = require("./js/DBFunctions.js");
const { scheduleAction } = require("./js/scheduler.js"); // Component : Scheduler for pending actions

const BOT_MESSAGE_TTL_MS = 60 * 60 * 1000;
const OTHER_MESSAGE_TTL_MS = 5 * 60 * 1000;

if (process.argv.length > 2 && process.argv[2] === "sharded") {
	console.log("sharded arrived!");
	createBot(process.env.MELPO_TOKEN).catch((error) => {
		console.error("Failed to start sharded bot:", error);
		process.exit(1);
	}); //Pass token directly from environment block - mat
}

async function createBot(token) {
	/*
	const myIntents = new IntentsBitField();
	myIntents.add(
		IntentsBitField.Flags.Guilds,
		IntentsBitField.Flags.GuildMembers,
		IntentsBitField.Flags.GuildModeration,
		IntentsBitField.Flags.GuildInvites,
		IntentsBitField.Flags.GuildMessages,
		IntentsBitField.Flags.GuildMessageReactions,
		IntentsBitField.Flags.DirectMessages,
		IntentsBitField.Flags.MessageContent,
	);
	*/
	const clientOptions = {
		partials: [Partials.Channel, Partials.GuildMember],
		intents: [
			IntentsBitField.Flags.Guilds,
			IntentsBitField.Flags.GuildMembers,
			IntentsBitField.Flags.GuildInvites,
			IntentsBitField.Flags.GuildMessages,
			IntentsBitField.Flags.DirectMessages,
			IntentsBitField.Flags.MessageContent,
		],
		allowedMentions: { parse: ["users", "roles"], repliedUser: true },
		sweepers: {
			messages: {
				interval: 300,
				filter: () => {
					const now = Date.now();
					return (message) => {
						const timestamp = message.editedTimestamp ?? message.createdTimestamp;
						if (!timestamp) return false;
						const isBotOrWebhook = message.author?.id === message.client.user?.id || Boolean(message.webhookId);
						const ttl = isBotOrWebhook ? BOT_MESSAGE_TTL_MS : OTHER_MESSAGE_TTL_MS;
						return now - timestamp > ttl;
					};
				},
			},
		},
		makeCache: Options.cacheWithLimits({
			MessageManager: 20,
			UserManager: {
				maxSize: 5000,
				keepOverLimit: (user) => user.id === user.client.user.id,
			},
			GuildMemberManager: {
				maxSize: 150,
				keepOverLimit: (member) => member.id === member.client.user?.id,
			},
			DMMessageManager: 5,
			VoiceStateManager: 0,
			GuildEmojiManager: 0,
			GuildStickerManager: 0,
			GuildBanManager: 0,
			GuildInviteManager: 0,
			ThreadMemberManager: 0,
			StageInstanceManager: 0,
			GuildScheduledEventManager: 0,
			AutoModerationRuleManager: 0,
			ApplicationEmojiManager: 0,
			PresenceManager: 0,
			ReactionManager: 0,
			ReactionUserManager: 0,
			GuildSoundboardSoundManager: 0,
		}),
	};

	const isSharded = process.argv.includes("sharded");
	if (isSharded) {
		clientOptions.shards = getInfo().SHARD_LIST;
		clientOptions.shardCount = getInfo().TOTAL_SHARDS;
	}

	const client = new Client(clientOptions);

	let clusterName = process.env.name ? process.env.name.split("_").pop() : "Custom";

	if (isSharded) {
		client.cluster = new ClusterClient(client);
		clusterName = `Cluster ${client.cluster.id}`;
		console_hooks.SetPrefix(`Cluster ${String(client.cluster.id)}`); //Tag cluster in console hooker - Mat
	}

	if (process.env.GLITCHTIP_DSN) {
		Sentry.init({
			dsn: process.env.GLITCHTIP_DSN,
			enableLogs: true,
			tracesSampleRate: 0,
			autoSessionTracking: false,
			sendDefaultPii: false,
			integrations: [
				Sentry.consoleLoggingIntegration({
					levels: ["log", "info", "warn", "error"],
				}),
			],
			// Modify event before sending as issue event to glitchtip
			beforeSend(event) {
				if (event.server_name) delete event.server_name;
				if (event.environment) delete event.environment;

				//remove unnecessary contexts
				if (event.contexts) {
					delete event.contexts.device;
					delete event.contexts.app;
					delete event.contexts.culture;
					delete event.contexts.cloud_resource;
					delete event.contexts.os;
				}

				return event;
			},
			// Modify breadcrumb before sending along with issue event to glitchtip
			beforeBreadcrumb(breadcrumb) {
				if (breadcrumb.category === "console") {
					if (breadcrumb?.data?.arguments) {
						delete breadcrumb.data.arguments;
					}
					if (breadcrumb?.data?.logger) {
						delete breadcrumb.data.logger;
					}
				}
				return breadcrumb;
			},
			// Modify log before sending to glitchtip logs
			beforeSendLog(log) {
				log.service = clusterName;
				log.attributes = { ...log.attributes, service: clusterName };
				return log;
			},
		});
	}

	client.inviteManager = new InviteManager(client);

	// const memoryManager = new MemoryManager(client);
	// memoryManager.start();

	// global.memoryManager = memoryManager;

	//Block : Node.js process hooks.
	{
		//unhandledRejection and uncaughtException are redirected to a common call, so used a common hook. - mat
		const _ErrorHook = async (error) => await ErrorHandler.handle(client, error);

		process.on("unhandledRejection", _ErrorHook);
		process.on("uncaughtException", _ErrorHook);
	}

	client.rest.on("rateLimited", async (rateLimitInfo) => {
		console.log("rate limited!");
		await ErrorHandler.handle(client, new RateLimitError(rateLimitInfo));
	});

	client.on("error", async (error) => await ErrorHandler.handle(client, error));

	console.log("Loading commands...");

	const loader = new CommandLoader(client);
	loader.loadAll();

	console.log("Commands loaded.");
	console.log("Loading events...");

	const eventsPath = path.join(__dirname, "events");
	const eventFiles = fs.readdirSync(eventsPath).filter((file) => file.endsWith(".js"));

	for (const file of eventFiles) {
		const filePath = path.join(eventsPath, file);
		const event = require(filePath);

		if (event.once) {
			client.once(event.name, (...args) => event.execute(...args));
		} else {
			client.on(event.name, (...args) => event.execute(...args, client));
		}
	}
	console.log("Events loaded.");

	client.on("guildCreate", async (guild) => {
		try {
			const serverEntry = await Blacklist.findOne({ where: { server_id: guild.id, blacklisted: true } });

			let ownerId = guild.ownerId;
			if (!ownerId) {
				try {
					const owner = await guild.fetchOwner();
					ownerId = owner?.id;
				} catch (fetchOwnerError) {
					console.error(`Failed to fetch owner for guild ${guild.id}:`, fetchOwnerError);
				}
			}

			const ownerEntry = ownerId ? await Blacklist.findOne({ where: { user_id: ownerId, blacklisted: true } }) : null;

			if (serverEntry || ownerEntry) {
				console.log(`Leaving blacklisted guild ${guild.id} (${serverEntry ? "server" : "owner"}).`);
				return await guild.leave();
			}
		} catch (error) {
			console.error("Blacklist check failed on guildCreate:", error);
		}

		if (client.user.id !== process.env.MELPO_ID && client.user.id !== "916372883087974440") {
			//custom bot, check guild limit
			const instance = await Instances.findOne({ where: { client_id: client.user.id } });

			if (!instance) {
				console.error(`No instance found for client_id ${client.user.id}`);
				return null;
			}

			const premium = await PremiumSubscription.findOne({ where: { status: "ACTIVE", id: instance.subscription_id } });

			if (!premium) {
				console.log("No active premium subscription found for this whitelabel bot.");
				return await guild.leave();
			}

			if (
				(premium.tier.startsWith("whitelabel_1") && client.guilds.cache.size > 1) ||
				(premium.tier.startsWith("whitelabel_3") && client.guilds.cache.size > 3)
			) {
				console.log(`Guild limit reached for custom bot. Leaving guild ${guild.id}.`);

				const user = await client.users.fetch(premium.purchaser_id).catch(() => null);
				if (user) {
					await user
						.send(
							`Your custom bot instance of Melpo Verifier has reached its guild limit and has left the guild "${guild.name}". Please contact support if you believe this is a mistake or manage your subscriptions at: https://melpo.app/premium`,
						)
						.catch(() => null);
				}

				return await guild.leave();
			}
		}

		await updateBotJoins();

		try {
			await ServerConfig.update({ left_at: null }, { where: { server_id: guild.id } });
			await Instances.findOrCreate({
				where: { client_id: client.user.id },
				defaults: { guilds: [] },
			});
			await Instances.update(
				{ guilds: sequelize.fn("array_append", sequelize.col("guilds"), guild.id) },
				{
					where: {
						client_id: client.user.id,
						[Op.or]: [{ guilds: null }, { [Op.not]: { guilds: { [Op.contains]: [guild.id] } } }],
					},
				},
			);
		} catch (error) {
			console.error("Failed to update guild list on guildCreate:", error);
		}
	});

	client.on("guildDelete", async (guild) => {
		if (guild.available === false || !guild.name || !guild.memberCount) return; //console.log("Received partial guild data:", guild);

		await updateBotLeaves();

		try {
			await Instances.update(
				{ guilds: sequelize.fn("array_remove", sequelize.col("guilds"), guild.id) },
				{ where: { client_id: client.user.id } },
			);

			// Mark bot as left
			const remaining = await Instances.findOne({ where: { guilds: { [Op.contains]: [guild.id] } } });
			if (!remaining) {
				await ServerConfig.update({ left_at: new Date() }, { where: { server_id: guild.id, left_at: null } });
			}
		} catch (error) {
			console.error("Failed to update guild list on guildDelete:", error);
		}
	});

	client.on("guildMemberAdd", async (member) => {
		if (!member || member.user.bot) return;

		let serverConfig;
		try {
			serverConfig = await ServerConfig.findOne({ where: { server_id: member.guild.id }, attributes: ["autorole"] });
		} catch (error) {
			console.error("Failed to fetch server config:", error);
			return;
		}

		//Go through any of the applications in that server and check if any of them has the auto-kick feature enabled. If so, schedule a kick action.
		if (await isPremiumServer(member.guild.id)) {
			const applications = await Application.findAll({
				where: { server_id: member.guild.id },
				attributes: ["id", "autoKickUnverifiedEnabled", "autoKickUnverifiedHours"],
			});
			for (const app of applications) {
				if (app.autoKickUnverifiedEnabled && app.autoKickUnverifiedHours > 0) {
					await scheduleAction({
						guildId: member.guild.id,
						userId: member.id,
						applicationId: app.id,
						actionType: "UNVERIFIED_KICK",
						durationMs: app.autoKickUnverifiedHours * 60 * 60 * 1000,
					});
				}
			}
		}

		if (!serverConfig?.autorole || !Array.isArray(serverConfig.autorole) || !serverConfig.autorole.length) return;

		try {
			const botMember = await member.guild.members.fetchMe().catch(() => null);
			if (!botMember?.permissions.has(PermissionsBitField.Flags.ManageRoles)) return;

			const hasUncachedRoles = serverConfig.autorole.some((id) => !member.guild.roles.cache.has(id));
			if (hasUncachedRoles) {
				await member.guild.roles.fetch().catch((error) => console.error("Failed to fetch guild roles:", error));
			}

			// WARNING: Will silently drop invalid roles without user notification. Might be nice to add in the future. -Milo
			const botHighestPosition = botMember.roles.highest.position;
			const validRoleIds = serverConfig.autorole.filter((roleId) => {
				const role = member.guild.roles.cache.get(roleId);
				return role && role.position < botHighestPosition && !role.managed;
			});

			if (!validRoleIds.length) return;

			await member.roles.add(validRoleIds, "Auto-role assignment").catch((roleError) => {
				if (roleError.code !== 10007) {
					console.error(`Failed to add autoroles for ${member.id} in (${member.guild.id}): ${roleError.message}`);
				}
			});
		} catch (error) {
			if (error.code !== 10007) {
				ErrorHandler.handle(client, error);
			}
		}
	});

	client.on("guildMemberRemove", async (member) => {
		if (!member?.guild?.id || !member.id) return;
		if (isBotKickInProgress(member.guild.id, member.id)) return;

		let applications, verification;

		try {
			[applications, verification] = await Promise.all([
				Application.findAll({
					where: { server_id: member.guild.id },
					attributes: [
						"id",
						"reviewchannel",
						"verifylogs",
						"usethreads",
						"branding_enabled",
						"custom_name",
						"custom_avatar_url",
					],
				}),
				Verification.findOne({ where: { userId: member.id }, attributes: ["userId", "guildVerifications"] }),
			]);
		} catch (error) {
			console.error("Failed to fetch configs:", error);
			return;
		}

		if (!applications?.length || !verification) return;

		const guildData = verification?.guildVerifications?.[member.guild.id];
		if (!guildData) return;

		for (const app of applications) {
			const appMessageIds = getMessageIds(verification, member.guild.id, app.id);
			if (!appMessageIds || appMessageIds.length === 0) continue;

			await processLeaveMessages({ client, member, application: app, messageIds: appMessageIds });
		}

		try {
			await cleanupVerificationData(verification, member.guild.id, member.id);
		} catch (error) {
			console.error("Failed to update verification:", error);
		}
	});

	process.on("exit", (code) => {
		console.log(`this shard is shutting down with exit code: ${code}`);
		if (client) {
			client.removeAllListeners();
			client.guilds.cache.clear();
			client.users.cache.clear();
			client.channels.cache.clear();
		}
	});

	process.on("SIGTERM", () => {
		console.log("Received SIGTERM, shutting down gracefully...");
		client?.inviteManager?.destroy();
		client?.destroy();
		process.exit(0);
	});

	process.on("SIGINT", () => {
		console.log("Received SIGINT, shutting down gracefully...");
		client?.inviteManager?.destroy();
		client?.destroy();
		process.exit(0);
	});

	console.log("Logging in...");

	const maxRetries = 10;
	for (let attempt = 0; attempt < maxRetries; attempt++) {
		try {
			await client.login(token);

			console.log("Successfully logged in!");

			break;
		} catch (error) {
			if (attempt === maxRetries - 1) throw error;

			//const delay = Math.min(Math.pow(2, attempt) * 1000, 60000);
			const delay = Math.min(2 ** attempt * 1000, 60000);
			console.log(`Login failed: ${error.message}, retrying in ${delay}ms...`);

			await new Promise((resolve) => setTimeout(resolve, delay));
		}
	}

	return client;
}

module.exports = { createBot };
