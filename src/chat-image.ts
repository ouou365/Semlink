export async function encodeChatImage(blob: Blob): Promise<string> {
	const bitmap = await createImageBitmap(blob);
	try {
		const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
		const canvas = createEl("canvas");
		canvas.width = Math.max(1, Math.round(bitmap.width * scale));
		canvas.height = Math.max(1, Math.round(bitmap.height * scale));
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error();
		ctx.fillStyle = "#fff";
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		return canvas.toDataURL("image/jpeg", 0.9);
	} finally { bitmap.close(); }
}
