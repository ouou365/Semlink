import * as cv from "@techstark/opencv-js";

// PaddleOCR.js refers to this type alias, which the OpenCV.js package omits.
declare module "@techstark/opencv-js" {
	export type OpenCv = typeof cv;
}
