const {
	ButtonBuilder,
	ActionRowBuilder,
	EmbedBuilder,
	MessageFlags,
	ContainerBuilder,
	TextDisplayBuilder,
	SeparatorBuilder,
	SeparatorSpacingSize,
	MediaGalleryBuilder,
} = require("discord.js");
const { QuestionId } = require("../dbObjects.js");
const { getApplicationByIdWithFallback } = require("../js/tempconfigfuncs.js");
// MAYBE EASIER TO CHANGE DATABASE TO A USER RELATED DATABASE, NOT MESSAGE ID RELATED DATABASE IN CASE IF THE USER LEAVES THE SERVER (USER -> GUILD1: {...}, gUILD2: {...})
const safeTruncate = (str) => (str.length > 1024 ? `${str.slice(0, 1024 - 3)}...` : str);

module.exports = async ({ interaction, client }) => {
	if (interaction.replied || interaction.deferred) {
		console.warn("Interaction already replied or deferred, skipping.");
		return;
	}

	await interaction.deferReply();

	const user = interaction.user;
	const info = await QuestionId.findOne({ where: { interactionMessageId: interaction.message.id } });

	if (!info) {
		return interaction.editReply({
			content: "This question is no longer available. It may have already been answered or expired.",
		});
	}

	const questionIdData = info.get({ plain: true });
	const guildId = info.guildId;
	const verificationMessageId = info.verificationMessageId;
	const channelId = info.channelId;
	const dmChannel = await user.createDM();
	const message = interaction.message;

	const applicationId = info.applicationId;

	const { application, error } = await getApplicationByIdWithFallback(applicationId, guildId);
	if (error) return interaction.editReply({ content: `Error: ${error}` });

	const confirmrow = new ActionRowBuilder().addComponents(
		new ButtonBuilder().setCustomId("answerquestion").setLabel("Answer").setStyle("Success"),
		// new ButtonBuilder().setCustomId("opt-out").setLabel("Opt-out").setStyle("Danger"),
	);

	const disabledconfirmrow = new ActionRowBuilder().addComponents(
		new ButtonBuilder().setCustomId("answerquestion").setLabel("Answer").setStyle("Success").setDisabled(true),
		// new ButtonBuilder().setCustomId("opt-out").setLabel("Opt-out").setStyle("Danger").setDisabled(true),
	);

	const replybutton = new ActionRowBuilder().addComponents(
		new ButtonBuilder().setCustomId(`question_${applicationId}_${user.id}`).setLabel("Reply").setStyle("Primary"),
	);

	const cancelButton = new ActionRowBuilder().addComponents(
		new ButtonBuilder().setCustomId("cancel").setLabel("Cancel").setStyle("Danger"),
	);
	const disabledcancelButton = new ActionRowBuilder().addComponents(
		new ButtonBuilder().setCustomId("cancel").setLabel("Cancel").setStyle("Danger").setDisabled(true),
	);

	await message.edit({ components: [disabledconfirmrow] });
	await interaction.editReply({
		content: `Please send your answer to the question you just pressed "answer" to`,
		components: [cancelButton],
	});
	const sendanswer = await interaction.fetchReply();

	await QuestionId.destroy({ where: { interactionMessageId: interaction.message.id } });

	const collectorFilter = (m) => m.author.id === user.id;
	const messageCollector = dmChannel.createMessageCollector({
		filter: collectorFilter,
		time: 3_600_000,
	});

	const buttonFilter = (i) => i.customId === "cancel" && i.user.id === user.id;
	const buttonCollector = dmChannel.createMessageComponentCollector({
		message: sendanswer,
		filter: buttonFilter,
		time: 3_600_000,
	});

	buttonCollector.on("collect", async (i) => {
		buttonCollector.stop("cancelled");
		messageCollector.stop("cancelled");
		await message.edit({ components: [confirmrow] }).catch(() => {});
		await QuestionId.create(questionIdData);
		await i.update({
			content: "cancelled your answer",
			components: [disabledcancelButton],
		});
		setTimeout(() => {
			void i.message.delete().catch(() => {});
		}, 5000);
	});

	messageCollector.on("end", async (_collected, reason) => {
		if (!buttonCollector.ended) buttonCollector.stop(reason);
		if (reason === "time") {
			await message.edit({ components: [confirmrow] }).catch(() => {});
			await QuestionId.create(questionIdData).catch(() => {});
			await sendanswer
				.edit({
					content:
						"This question prompt timed out after 1 hour. Click **Answer** button above again whenever you're ready to reply.",
					components: [],
				})
				.catch(() => {});
		}
	});

	const verificationChannelId = application.reviewchannel;

	messageCollector.on("collect", async (m) => {
		const imageSubmission = application?.imageSubmission ?? true;
		if (imageSubmission === false && m.attachments?.size > 0) {
			await dmChannel.send("Images are not allowed. Please try again with text only.");
			return;
		}

		messageCollector.stop("answered");
		buttonCollector.stop("answered");

		let totalcontent = m.content;
		let answercontent = m.content;
		const attachmentUrls = [];

		// Truncate if too long
		answercontent = safeTruncate(answercontent);

		const questionform = interaction.message.embeds[0];
		if (totalcontent.length + questionform.fields[0].value.length > 3800)
			totalcontent = String(totalcontent.substring(0, 3800 - questionform.fields[0].value.length)).concat("...");

		const rolesToPing = Array.isArray(application.questionpingrole)
			? application.questionpingrole?.map((roleId) => `<@&${roleId}>`).join(" ")
			: application.questionpingrole
				? `<@&${application.questionpingrole}>`
				: null;

		const container = new ContainerBuilder({
			accent_color: 4161521,
		}).addTextDisplayComponents(
			new TextDisplayBuilder({
				content: `${rolesToPing ? `-# ${rolesToPing}` : ""}\n### Question answered by <@${user.id}>\n**Question:**\n${interaction.message.embeds[0].fields[0].value}\n**Answer:**\n${totalcontent}`,
				spacing_size: SeparatorSpacingSize.Small,
			}),
		);

		if (m.attachments.size > 0) {
			const mediaItems = [];
			for (const attachment of m.attachments.values()) {
				attachmentUrls.push(attachment.url);

				//if (attachment.contentType && attachment.contentType.startsWith("image/")) {
				if (attachment.contentType?.startsWith("image/")) mediaItems.push({ media: { url: attachment.url } });
			}

			if (mediaItems.length > 0) {
				container.addSeparatorComponents(new SeparatorBuilder({ spacing: SeparatorSpacingSize.Small }));

				container.addMediaGalleryComponents(new MediaGalleryBuilder({ items: mediaItems }));
			}
		}

		const answerform = EmbedBuilder.from(questionform)
			.addFields({ name: "Answer", value: answercontent })
			.setColor("#008000");

		//await interaction.editReply({
		//	components: [disabledconfirmrow],
		//	embeds: [answerform],
		//});
		//await sendanswer.edit({ content: "Answer submitted!", components: [] });
		await sendanswer.edit({ content: "", components: [], embeds: [answerform] });

		if (client.user.id === "849613551080701983" || client.user.id === "916372883087974440") {
			return client.cluster.broadcastEval(
				async (c, { verificationChannelId, verificationMessageId, replybutton, container, channelId, guildId }) => {
					const guild = c.guilds.cache.get(guildId);
					if (!guild) return;

					// Get the thread attached to the verification message
					let threadchannelid = null;
					let verificationMessage = null;
					const verificationChannel = await c.channels.fetch(verificationChannelId).catch(() => null);

					if (verificationChannelId !== channelId) {
						threadchannelid = channelId;
					} else {
						try {
							if (verificationChannel) {
								verificationMessage = await verificationChannel.messages.fetch(verificationMessageId);
								threadchannelid = verificationMessage?.thread?.id;
							}
						} catch (error) {
							console.error("Error fetching verification message or thread:", error);
						}
					}

					if (verificationChannel) {
						const { MessageFlags } = require("discord.js");

						const threadChannel = threadchannelid ? await c.channels.fetch(threadchannelid).catch(() => null) : null;
						if (threadChannel) {
							await threadChannel.send({
								flags: [MessageFlags.IsComponentsV2],
								components: [container, replybutton],
							});
						} else if (verificationMessage) {
							await verificationMessage.reply({
								flags: [MessageFlags.IsComponentsV2],
								components: [container, replybutton],
							});
						}
					}
					return false;
				},
				{
					context: {
						verificationChannelId: verificationChannelId,
						verificationMessageId: verificationMessageId,
						replybutton: replybutton.toJSON(),
						container: container.toJSON(),
						channelId: channelId,
						guildId: guildId,
					},
				},
			);
		} else {
			let threadchannelid = null;
			let verificationMessage = null;
			const verificationChannel = client.channels.cache.get(verificationChannelId);

			if (verificationChannelId !== channelId) {
				threadchannelid = channelId;
			} else {
				try {
					if (verificationChannel) {
						verificationMessage = await verificationChannel.messages.fetch(verificationMessageId);
						threadchannelid = verificationMessage?.thread?.id;
					}
				} catch (error) {
					console.error("Error fetching verification message or thread:", error);
				}
			}

			if (threadchannelid) {
				const threadChannel = client.channels.cache.get(threadchannelid);
				await threadChannel.send({
					flags: [MessageFlags.IsComponentsV2],
					components: [container, replybutton],
				});
			} else if (verificationMessage) {
				await verificationMessage.reply({
					flags: [MessageFlags.IsComponentsV2],
					components: [container, replybutton],
				});
			}

			return false;
		}
	});
};
