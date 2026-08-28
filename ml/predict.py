import argparse

from PIL import Image
from PIL import ImageStat

import torch
import torch.nn as nn
from torchvision import transforms
from torchvision.models import mobilenet_v2


CLASS_NAMES = {
	0: "normal",
	1: "waterlogged",
	2: "infrastructure_damage",
	3: "submerged_vehicle",
	4: "severe_flood_damage",
}

MODEL_PATH = "best_skyguardians_model.pth"


def get_device():
	if torch.backends.mps.is_available():
		return torch.device("mps")
	if torch.cuda.is_available():
		return torch.device("cuda")
	return torch.device("cpu")


def load_model(device):
	model = mobilenet_v2(weights=None)
	model.classifier[1] = nn.Linear(
		model.classifier[1].in_features,
		len(CLASS_NAMES)
	)

	state_dict = torch.load(
		MODEL_PATH,
		map_location=device,
		weights_only=False
	)
	if "model_state_dict" in state_dict:
		state_dict = state_dict["model_state_dict"]
	model.load_state_dict(state_dict)
	model.to(device)
	model.eval()

	return model


def is_invalid_image(image):
	stats = ImageStat.Stat(image.convert("RGB"))
	mean = sum(stats.mean) / 3
	variance = sum(stats.var) / 3
	return mean <= 2 or mean >= 253 or variance <= 2


def main():
	parser = argparse.ArgumentParser(
		description="Predict disaster damage from an image."
	)
	parser.add_argument("image_path", help="Path to the input image")
	args = parser.parse_args()

	device = get_device()
	model = load_model(device)

	transform = transforms.Compose([
		transforms.Resize((224, 224)),
		transforms.ToTensor(),
		transforms.Normalize(
			[0.485, 0.456, 0.406],
			[0.229, 0.224, 0.225]
		),
	])

	image = Image.open(args.image_path).convert("RGB")
	if is_invalid_image(image):
		print("Predicted Damage: uncertain")
		print("Confidence: 0.00%")
		return

	image_tensor = transform(image).unsqueeze(0).to(device)

	with torch.no_grad():
		outputs = model(image_tensor)
		probabilities = torch.softmax(outputs, dim=1)
		confidence, predicted_index = probabilities.max(dim=1)

	predicted_class = CLASS_NAMES[predicted_index.item()]
	confidence_percentage = confidence.item() * 100

	print(f"Predicted Damage: {predicted_class}")
	print(f"Confidence: {confidence_percentage:.2f}%")


if __name__ == "__main__":
	main()
