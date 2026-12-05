const { SlashCommandBuilder, EmbedBuilder, PermissionsBitField, MessageFlags } = require("discord.js");
const {
	Application,
	GuildWebhook,
	PendingActions,
	ServerConfig,
	TempApplication,
	TempConfig,
	sequelize,
} = require("../../dbObjects.js");

module.exports = {
	data: new SlashCommandBuilder()
		.setName("reset")
		.setDescription("Reset your current server configuration")
		.setContexts(0),
	async execute({ interaction }) {
		if (!interaction.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
			return interaction.reply({
				content: "You need the `Manage Server` permission to run this command.",
				flags: MessageFlags.Ephemeral,
			});
		}

		await interaction.deferReply();

		const guildId = interaction.guild.id;
		const [applications, tempApplications] = await Promise.all([
			Application.findAll({ where: { server_id: guildId } }),
			TempApplication.findAll({ where: { server_id: guildId } }),
		]);

		await sequelize.transaction(async (t) => {
			await TempApplication.destroy({ where: { server_id: guildId }, transaction: t });
			await Application.destroy({ where: { server_id: guildId }, transaction: t });
			await TempConfig.destroy({ where: { server_id: guildId }, transaction: t });
			await GuildWebhook.destroy({ where: { guild_id: guildId }, transaction: t });
			await PendingActions.destroy({ where: { guildId }, transaction: t });
			await ServerConfig.destroy({ where: { server_id: guildId }, transaction: t });
		});

		try {
			const { purgeServerImages } = require("../../js/customizationImages.js");
			await purgeServerImages(guildId, [...applications, ...tempApplications]);
		} catch (error) {
			console.error(`Failed to purge R2 images during /reset for server ${guildId}:`, error);
		}

		const Embed = new EmbedBuilder()
			.setColor("#3f7ff1")
			.setTitle("Server configuration reset")
			.setDescription(
				"Your server configuration has been completely reset. You can now run `/setup` to set up the bot again.",
			);

		return interaction.editReply({ embeds: [Embed] });
	},
};
