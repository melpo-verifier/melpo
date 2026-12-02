const { ButtonBuilder, ActionRowBuilder, MessageFlags } = require("discord.js");
const { getApplicationById } = require("../js/tempconfigfuncs.js");
const { checkManagerPermission, relinkAttachments } = require("../js/verificationHandler.js");

module.exports = async ({ interaction, applicationId, context }) => {
	await interaction.deferUpdate();

	const { application, error } = await getApplicationById(applicationId, interaction.guild.id);
	if (error) {
		return interaction.followUp({ content: `Error: ${error}`, flags: MessageFlags.Ephemeral });
	}

	// Permission check
	const permCheck = await checkManagerPermission(interaction, application);
	if (!permCheck.allowed) {
		return interaction.followUp({
			content: permCheck.message,
			flags: MessageFlags.Ephemeral,
		});
	}

	const originalComponents = interaction.message.components;

	// Check if verification already in progress
	if (originalComponents.some((c) => c.components?.some((cc) => cc.customId?.includes("verifyconfirm")))) return;

	const applicantId = context?.[1] || "";

	// Create confirm buttons
	const verifyRow = new ActionRowBuilder().addComponents(
		new ButtonBuilder()
			.setCustomId(`verifyconfirm_${applicationId}_${interaction.user.id}${applicantId ? `_${applicantId}` : ""}`)
			.setLabel("Confirm Accept")
			.setStyle("Success"),
		new ButtonBuilder()
			.setCustomId(`reasonverify_${applicationId}${applicantId ? `_${applicantId}` : ""}`)
			.setLabel("Accept with Reason")
			.setStyle("Success"),
		new ButtonBuilder()
			.setCustomId(`returntomenu_${applicationId}${applicantId ? `_${applicantId}` : ""}`)
			.setLabel("Cancel")
			.setStyle("Danger"),
	);

	const { container, files } = relinkAttachments(interaction.message);
	const editPayload = {
		flags: [MessageFlags.IsComponentsV2],
		components: [container, verifyRow],
	};
	if (files) editPayload.files = files;
	await interaction.editReply(editPayload);
};
