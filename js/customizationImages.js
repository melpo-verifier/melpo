const {
	S3Client,
	PutObjectCommand,
	DeleteObjectCommand,
	DeleteObjectsCommand,
	CopyObjectCommand,
	ListObjectsV2Command,
} = require("@aws-sdk/client-s3");
const crypto = require("node:crypto");

const REQUIRED_ENV = [
	"S3ACCOUNT_ID",
	"S3ACCESS_KEY_ID",
	"S3SECRET_ACCESS_KEY",
	"S3BUCKET_NAME",
	"S3ENDPOINT",
	"S3PUBLIC_BASE_URL",
];

const missingEnv = REQUIRED_ENV.filter((key) => !process.env[key]);
if (missingEnv.length)
	throw new Error(`Missing S3 configuration: ${missingEnv.join(", ")}. Update your environment variables.`);

const BUCKET = process.env.S3BUCKET_NAME;
const ACCOUNT_ID = process.env.S3ACCOUNT_ID;
const PUBLIC_BASE = (process.env.S3PUBLIC_BASE_URL || process.env.S3ENDPOINT).replace(/\/$/, "");

//Note : Hard coded end point might be advised to be changed for local testing or other potential cloud provider options outside cloudflare.
const r2Client = new S3Client({
	region: "auto",
	endpoint: `https://${ACCOUNT_ID}.r2.cloudflarestorage.com`,
	credentials: {
		accessKeyId: process.env.S3ACCESS_KEY_ID,
		secretAccessKey: process.env.S3SECRET_ACCESS_KEY,
	},
});

const PREFIX_ROOT = "customizations";
const TEMP_FOLDER = "temp";

const getImageKey = (image) => {
	if (!image) return null;
	if (typeof image === "string") {
		if (image.startsWith(`${PREFIX_ROOT}/`)) return image;
		const publicPrefix = `${PUBLIC_BASE}/${PREFIX_ROOT}/`;
		if (image.startsWith(publicPrefix)) return image.slice(PUBLIC_BASE.length + 1);
		return null;
	}
	if (typeof image === "object" && typeof image.key === "string" && image.key.length > 0) {
		return image.key;
	}
	return null;
};

const isR2ImageResource = (image) => Boolean(getImageKey(image));

const sanitizeAppName = (name = "") =>
	name
		.toString()
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/gi, "-")
		.replace(/^-+|-+$/g, "") || "app";

const generateFileId = () => crypto.randomUUID().replace(/-/g, "");
const buildBasePrefix = (serverId, appName) => `${PREFIX_ROOT}/${serverId}/${sanitizeAppName(appName)}`;
const buildSectionPrefix = ({ serverId, appName, section, scope = "final" }) => {
	const base = buildBasePrefix(serverId, appName);
	if (scope === "temp") return `${base}/${TEMP_FOLDER}/${section}/`;
	return `${base}/${section}/`;
};

const buildKey = ({ serverId, appName, section, extension, scope = "temp", fileId }) => {
	const prefix = buildSectionPrefix({ serverId, appName, section, scope });
	const resolvedFileId = fileId || generateFileId();
	return `${prefix}${resolvedFileId}.${extension}`;
};

const getPublicUrl = (key) => {
	if (!key) return null;
	return `${PUBLIC_BASE}/${key}`;
};

const isTempKey = (key) => Boolean(key && (key.split("/").includes(TEMP_FOLDER) || key.includes("_temp")));

const getFinalKeyFromTemp = (key) => {
	if (!key || !isTempKey(key)) return key;

	const segments = key.split("/");
	const tempIndex = segments.indexOf(TEMP_FOLDER);
	if (tempIndex !== -1) {
		const finalSegments = [...segments];
		finalSegments.splice(tempIndex, 1);
		return finalSegments.join("/");
	}

	return key.replace("_temp", "");
};

async function uploadCustomizationImage({ serverId, appName, section, buffer, contentType, extension }) {
	if (!Buffer.isBuffer(buffer)) throw new Error("uploadCustomizationImage expects a Buffer");

	const fileId = generateFileId();
	const key = buildKey({ serverId, appName, section, extension, scope: "temp", fileId });

	const command = new PutObjectCommand({
		Bucket: BUCKET,
		Key: key,
		Body: buffer,
		ContentType: contentType,
		CacheControl: "public, max-age=31536000, immutable",
	});

	await r2Client.send(command);

	return {
		key,
		url: getPublicUrl(key),
	};
}

async function promoteCustomizationImage(image) {
	const key = getImageKey(image);
	if (!key) return image;
	if (!isTempKey(key)) return key;

	const finalKey = getFinalKeyFromTemp(key);
	const copyCommand = new CopyObjectCommand({
		Bucket: BUCKET,
		Key: finalKey,
		CopySource: `${BUCKET}/${encodeURIComponent(key).replace(/%2F/g, "/")}`,
	});

	try {
		await r2Client.send(copyCommand);
		await deleteImage(key);
	} catch (error) {
		if (error.name !== "NoSuchKey" && error.Code !== "NoSuchKey")
			console.error(`Failed to promote image ${key}:`, error);
	}

	return finalKey;
}

async function deleteImage(image) {
	const key = getImageKey(image);
	if (!key) return;

	const command = new DeleteObjectCommand({
		Bucket: BUCKET,
		Key: key,
	});

	await r2Client.send(command);
}

async function listSectionObjects({ serverId, appName, section }) {
	const finalPrefix = buildSectionPrefix({ serverId, appName, section, scope: "final" });
	const tempPrefix = buildSectionPrefix({ serverId, appName, section, scope: "temp" });

	const [finalObjects, tempObjects] = await Promise.all([
		listObjectsForPrefix(finalPrefix),
		listObjectsForPrefix(tempPrefix),
	]);

	return [
		...finalObjects.map((obj) => ({ ...obj, scope: "final" })),
		...tempObjects.map((obj) => ({ ...obj, scope: "temp" })),
	];
}

async function listObjectsForPrefix(prefix) {
	const objects = [];
	let continuationToken;

	do {
		const response = await r2Client.send(
			new ListObjectsV2Command({
				Bucket: BUCKET,
				Prefix: prefix,
				ContinuationToken: continuationToken,
			}),
		);

		if (response.Contents) objects.push(...response.Contents.filter((obj) => obj?.Key));

		continuationToken = response.NextContinuationToken;
	} while (continuationToken);

	return objects;
}

async function purgeOldImages({ serverId, appName, section, keepKey, filter = "all" }) {
	const objects = await listSectionObjects({ serverId, appName, section });
	const keysToDelete = [];
	const scopeFilter =
		filter === "temp" ? new Set(["temp"]) : filter === "final" ? new Set(["final"]) : new Set(["temp", "final"]);

	for (const object of objects) {
		if (!object.Key) continue;
		if (keepKey && object.Key === keepKey) continue;
		if (!scopeFilter.has(object.scope || (isTempKey(object.Key) ? "temp" : "final"))) continue;

		keysToDelete.push(object.Key);
	}

	if (keysToDelete.length === 0) return;

	const chunks = [];
	for (let i = 0; i < keysToDelete.length; i += 1000) chunks.push(keysToDelete.slice(i, i + 1000));

	console.log(`Purging ${keysToDelete.length} images from section ${section} (server: ${serverId}, app: ${appName})`);

	for (const chunk of chunks) {
		await r2Client.send(
			new DeleteObjectsCommand({
				Bucket: BUCKET,
				Delete: {
					Objects: chunk.map((Key) => ({ Key })),
					Quiet: true,
				},
			}),
		);
	}
}

const IMAGE_FIELDS = [
	"verifychannelembed",
	"startmessage",
	"finishmessage",
	"verifymessage",
	"denymessage",
	"kickmessage",
	"verificationwelcomemessage",
];

function collectR2Keys(fieldData) {
	if (!fieldData) return [];

	const keys = [];
	const stack = [fieldData];

	while (stack.length > 0) {
		const node = stack.pop();
		if (!node) continue;

		const imageKey = getImageKey(node.image);
		const thumbKey = getImageKey(node.accessory?.image);
		if (imageKey) keys.push(imageKey);
		if (thumbKey) keys.push(thumbKey);

		if (Array.isArray(node.blocks)) {
			stack.push(...node.blocks);
		}
	}

	return keys;
}

async function purgeServerImages(serverId, records = []) {
	if (!serverId) return;

	const keySet = new Set();
	const serverObjects = await listObjectsForPrefix(`${PREFIX_ROOT}/${serverId}/`);
	for (const obj of serverObjects) {
		if (obj?.Key) keySet.add(obj.Key);
	}

	for (const record of records) {
		if (!record) continue;
		const avatarKey = getImageKey(record.custom_avatar_url);
		if (avatarKey) keySet.add(avatarKey);

		for (const field of IMAGE_FIELDS) {
			for (const key of collectR2Keys(record[field])) {
				keySet.add(key);
			}
		}
	}

	const keysToDelete = [...keySet];
	if (keysToDelete.length === 0) return;

	const chunks = [];
	for (let i = 0; i < keysToDelete.length; i += 1000) {
		chunks.push(keysToDelete.slice(i, i + 1000));
	}

	console.log(`Purging ${keysToDelete.length} R2 customization images for server ${serverId}`);

	for (const chunk of chunks) {
		await r2Client.send(
			new DeleteObjectsCommand({
				Bucket: BUCKET,
				Delete: {
					Objects: chunk.map((Key) => ({ Key })),
					Quiet: true,
				},
			}),
		);
	}
}

module.exports = {
	uploadCustomizationImage,
	promoteCustomizationImage,
	deleteImage,
	purgeOldImages,
	purgeServerImages,
	collectR2Keys,
	isR2ImageResource,
	getPublicUrl,
	sanitizeAppName,
	getImageKey,
	isTempKey,
};
