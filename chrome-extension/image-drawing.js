export function imageDrawing(canvas) {
  const context = canvas.getContext("2d");
  function bounds(shape) {
    const x = Math.min(shape.x, shape.endX ?? shape.x),
      y = Math.min(shape.y, shape.endY ?? shape.y);
    return {
      x,
      y,
      width: Math.abs((shape.endX ?? shape.x) - shape.x),
      height: Math.abs((shape.endY ?? shape.y) - shape.y),
    };
  }
  function pixelBounds(shape, width = canvas.width, height = canvas.height) {
    const box = bounds(shape),
      x = Math.max(0, Math.floor(box.x)),
      y = Math.max(0, Math.floor(box.y));
    return {
      x,
      y,
      width: Math.max(0, Math.min(width - x, Math.ceil(box.width))),
      height: Math.max(0, Math.min(height - y, Math.ceil(box.height))),
    };
  }
  function temporary(width, height) {
    const result = document.createElement("canvas");
    result.width = width;
    result.height = height;
    return result;
  }
  function imageEffect(ctx, shape) {
    const box = pixelBounds(shape, ctx.canvas.width, ctx.canvas.height);
    if (!box.width || !box.height) return;
    if (shape.type === "pixelate") {
      const block = shape.strength || 16;
      const small = temporary(
        Math.max(1, Math.ceil(box.width / block)),
        Math.max(1, Math.ceil(box.height / block)),
      );
      small
        .getContext("2d")
        .drawImage(
          ctx.canvas,
          box.x,
          box.y,
          box.width,
          box.height,
          0,
          0,
          small.width,
          small.height,
        );
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(small, box.x, box.y, box.width, box.height);
    } else {
      // Sample padding around the region, then clip the final blur to that region.
      const padding = Math.ceil((shape.strength || 16) * 3),
        x = Math.max(0, box.x - padding),
        y = Math.max(0, box.y - padding);
      const width = Math.min(ctx.canvas.width - x, box.width + padding * 2),
        height = Math.min(ctx.canvas.height - y, box.height + padding * 2);
      const sample = temporary(width, height);
      sample.getContext("2d").drawImage(ctx.canvas, x, y, width, height, 0, 0, width, height);
      ctx.beginPath();
      ctx.rect(box.x, box.y, box.width, box.height);
      ctx.clip();
      ctx.filter = `blur(${shape.strength || 16}px)`;
      ctx.drawImage(sample, x, y);
    }
  }
  function drawShape(ctx, shape, isPreview = false) {
    ctx.save();
    ctx.lineWidth = shape.lineWidth || 6;
    ctx.strokeStyle = shape.color || "#ef4444";
    ctx.fillStyle = shape.color || "#ef4444";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const box = bounds(shape);
    if (shape.type === "pen") {
      ctx.beginPath();
      for (const [index, point] of shape.points.entries())
        index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y);
      if (shape.points.length === 1) ctx.lineTo(shape.points[0].x + 0.1, shape.points[0].y + 0.1);
      ctx.stroke();
    } else if (shape.type === "redact") {
      const rect = pixelBounds(shape);
      ctx.fillStyle = "#000";
      ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    } else if (shape.type === "rectangle")
      shape.fill
        ? ctx.fillRect(box.x, box.y, box.width, box.height)
        : ctx.strokeRect(box.x, box.y, box.width, box.height);
    else if (shape.type === "ellipse") {
      ctx.beginPath();
      ctx.ellipse(
        box.x + box.width / 2,
        box.y + box.height / 2,
        box.width / 2,
        box.height / 2,
        0,
        0,
        Math.PI * 2,
      );
      shape.fill ? ctx.fill() : ctx.stroke();
    } else if (shape.type === "highlight") {
      ctx.globalAlpha = 0.32;
      ctx.fillRect(box.x, box.y, box.width, box.height);
    } else if (shape.type === "line" || shape.type === "arrow") {
      ctx.beginPath();
      ctx.moveTo(shape.x, shape.y);
      ctx.lineTo(shape.endX, shape.endY);
      ctx.stroke();
      if (shape.type === "arrow") {
        const angle = Math.atan2(shape.endY - shape.y, shape.endX - shape.x),
          head = Math.max(14, ctx.lineWidth * 3);
        ctx.beginPath();
        ctx.moveTo(
          shape.endX - head * Math.cos(angle - Math.PI / 6),
          shape.endY - head * Math.sin(angle - Math.PI / 6),
        );
        ctx.lineTo(shape.endX, shape.endY);
        ctx.lineTo(
          shape.endX - head * Math.cos(angle + Math.PI / 6),
          shape.endY - head * Math.sin(angle + Math.PI / 6),
        );
        ctx.stroke();
      }
    } else if (shape.type === "text") {
      ctx.font = `600 ${shape.fontSize}px system-ui,sans-serif`;
      ctx.textBaseline = "top";
      shape.text
        .split("\n")
        .forEach((line, index) =>
          ctx.fillText(line, shape.x, shape.y + index * shape.fontSize * 1.3),
        );
    } else if (shape.type === "step") {
      const radius = Math.max(14, shape.fontSize * 0.72);
      ctx.beginPath();
      ctx.arc(shape.x, shape.y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = Math.max(2, radius * 0.1);
      ctx.stroke();
      ctx.fillStyle = "#fff";
      ctx.font = `700 ${shape.fontSize}px system-ui,sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(shape.number), shape.x, shape.y + 1);
    } else if (["crop", "blur", "pixelate"].includes(shape.type) && isPreview) {
      ctx.lineWidth = Math.max(1, canvas.width / 700);
      ctx.setLineDash([10, 6]);
      ctx.strokeStyle = "#5688ff";
      ctx.fillStyle = "#5688ff22";
      ctx.fillRect(box.x, box.y, box.width, box.height);
      ctx.strokeRect(box.x, box.y, box.width, box.height);
    } else if (["blur", "pixelate"].includes(shape.type)) imageEffect(ctx, shape);
    ctx.restore();
  }
  function transform(action) {
    const source = temporary(canvas.width, canvas.height);
    source.getContext("2d").drawImage(canvas, 0, 0);
    if (action.type === "crop") {
      canvas.width = action.rect.width;
      canvas.height = action.rect.height;
      context.drawImage(
        source,
        action.rect.x,
        action.rect.y,
        action.rect.width,
        action.rect.height,
        0,
        0,
        canvas.width,
        canvas.height,
      );
    } else if (action.type === "resize") {
      canvas.width = action.width;
      canvas.height = action.height;
      context.imageSmoothingQuality = "high";
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
    } else if (action.type === "rotate") {
      canvas.width = source.height;
      canvas.height = source.width;
      context.save();
      context.translate(canvas.width / 2, canvas.height / 2);
      context.rotate((action.direction * Math.PI) / 2);
      context.drawImage(source, -source.width / 2, -source.height / 2);
      context.restore();
    } else if (action.type === "flip") {
      context.save();
      context.setTransform(
        action.horizontal ? -1 : 1,
        0,
        0,
        action.horizontal ? 1 : -1,
        action.horizontal ? canvas.width : 0,
        action.horizontal ? 0 : canvas.height,
      );
      context.drawImage(source, 0, 0);
      context.restore();
    }
  }
  return { pixelBounds, temporary, drawShape, transform };
}
