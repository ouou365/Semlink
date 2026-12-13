import { goHeaders, modelEndpoint, modelsUrl } from "./model-endpoints";
import { providerLabel, providerRank, SERIES_FOLDER, compareProviders } from "./provider-display";
// ========================================
// Semlink - Settings: Models tab (provider list)
// ========================================
// DSH-style provider management: a vertical list of unified model providers
// (SiliconFlow, Hugging Face, DeepSeek, … — embedding and chat are
// not distinct provider kinds), one editor card open at a time, plus "Add
// provider" (catalog) and "Add a custom provider" flows. Providers support
// fetching the model list from their own endpoint.

import { App, Modal, Notice, Setting, ToggleComponent, requestUrl, setIcon } from "obsidian";
import type SmartVaultPlugin from "../main";
import type { ChatApiFormat, ChatModel, EmbeddingProvider, ModelProvider, SmartVaultSettings } from "./types";
import { getLang, t } from "./i18n";
import { capabilities } from "./model-capabilities";
import { presets, syncCatalogModels, serviceAddress } from "./plugin-catalog";
import { collectedIcons } from "./collected-models";
import { markDestructive } from "./ui-compat";

// ──── Tab state (owned by SmartVaultSettingTab, survives re-renders) ────

/** Model-tab UI state: which provider is selected + model search text.
 *  Editing happens in a modal, so there is no expanded row state to keep
 *  across re-renders. */
export type ModelsTabState = {
	selected?: string;
	search?: string;
	modelSel?: string;
	/** 中栏供应商搜索词（就地过滤，不整页重建）。 */
	providerSearch?: string;
	/** 内层两个滚动列表的位置，整页刷新后恢复。 */
	providerScroll?: number;
	rowsScroll?: number;
	/** 窄幅（容器 ≤480px）钻入态：只显示配置列，供应商列表隐藏；
	 *  两栏（>480）常驻，此状态在两栏进入时清除。 */
	drilled?: boolean;
};

export const EMPTY_MODELS_TAB_STATE: ModelsTabState = {};

/** Parse a context-window input like "32000", "32K", "1.5M" into token count. */
export function parseContextWindow(raw: string): number | null {
	const m = /^\s*(\d+(?:\.\d+)?)\s*([kKmM]?)\s*$/.exec(raw);
	if (!m) return null;
	const n = parseFloat(m[1]);
	if (!(n > 0)) return null;
	const unit = m[2].toLowerCase();
	return Math.round(n * (unit === "k" ? 1_000 : unit === "m" ? 1_000_000 : 1));
}

/** Format a token count with a K/M suffix: 128000 → "128K", 1000000 → "1M". */
export function formatContextWindow(n: number): string {
	if (!(n > 0)) return String(n);
	const fmt = (v: number, unit: string): string => {
		const rounded = Math.round(v * 10) / 10;
		return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}${unit}`;
	};
	if (n >= 1_000_000) return fmt(n / 1_000_000, "M");
	if (n >= 1_000) return fmt(n / 1_000, "K");
	return String(n);
}

/** Inline SVG provider logos (MIT — lobehub/lobe-icons). Key = normalized provider name (lowercase, no spaces). */
const PROVIDER_LOGOS: Record<string, string> = {
	"perplexity": `<svg height="1em" style="flex:none;line-height:1" viewBox="0 0 24 24" width="1em" xmlns="http://www.w3.org/2000/svg"><title>Perplexity</title><path d="M19.785 0v7.272H22.5V17.62h-2.935V24l-7.037-6.194v6.145h-1.091v-6.152L4.392 24v-6.465H1.5V7.188h2.884V0l7.053 6.494V.19h1.09v6.49L19.786 0zm-7.257 9.044v7.319l5.946 5.234V14.44l-5.946-5.397zm-1.099-.08l-5.946 5.398v7.235l5.946-5.234V8.965zm8.136 7.58h1.844V8.349H13.46l6.105 5.54v2.655zm-8.982-8.28H2.59v8.195h1.8v-2.576l6.192-5.62zM5.475 2.476v4.71h5.115l-5.115-4.71zm13.219 0l-5.115 4.71h5.115v-4.71z" fill="#22B8CD" fill-rule="nonzero"></path></svg>`,
	"nomic": `<svg viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg"><image width="48" height="48" href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAC9klEQVR4nNWYv0srQRDHd2c3RiHgDwQtAgErKyVWFiIqCDY2CVhbpBLMP+C/YHmddpYipBUbsbnKQisFW0mwioJ6mN2Zx7uBQxLdvCQX3fepjruZ3e/N7s7MnSQi4RMgPAOEZ4DwDBCeAcIzQHgGCM8A4Rm6Dx9rbWc6hRi3jZRSKeUeXPqWqXUfPkEQNBoNAOCXAQBr7erq6ubmJiJyDL60KRaL5XIZET/Hsh3qnUKh0DnO1tYWERljHDalUomIWq2WY/B+NvXU1JTWemRkRMfwxc3Nzevrq1KKQ9JmMzo6qrUeHx/vOng/gqy15hMfHx9EVK/Xz8/P+WmnDcOP0hf0HYeHh2Jg0hFkrVVKhWF4cnKitUbEXxYkhOCzU61WHx4eAMAY88uCKN7LzWZze3u70Wjkcrmfy0PuIN3d3a2trb29vSUqhyiIiBDRMQ1rur+/T+yHtWREZK3lYqS16zVYk5RS9MU/RQjjOZRSiHh1dfX09OSecrinzFoLAIh4fHy8tLS0vr7++PiIiHzURdp0iRARKaWur6/39/fDMBRCcJzy+bwxpl6vc/lMsWVwRYgz/enp6crKShiGWmteKSLa2Ni4vb2tVCq8x13VO0VBRCSlrNVqURRls1ljTLI53t/fp6enj46Ozs7OJiYmkq5juIKYXC4npWyri7xSURSVSqXLy8t8Ps9b7ScE4TeJR0qptW61WouLixcXFzMzM106r7QEuclkMsaY+fn5Wq2WzWZljBiAFIKs4zgtLy8HQTB4LkjndGTiOFUqlXK5bIwZRFN6xxX+Js8gCCYnJ/l4eiFodnb24OBgkN3d3U3F1bSNLxeFk/je3l6hUJBSJh2+26tnQS8vL8aYKIq4UeeL5+fnTkspJSKOjY1Vq1Vu/pP23uHVQy3jsO/s7MzNzSmlODfyxcLCQmLwGf4M2t3dbTabiMh1JvEqFotfev3nn9K2998G3M113v8vfzaA8AwQngHCM0B4BgjPAOEZIDwDfltAO38Ary0jLuVi06oAAAAASUVORK5CYII="/></svg>`,
	"mixedbread": `<svg viewBox="0 0 180 180" xmlns="http://www.w3.org/2000/svg"><image width="180" height="180" href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAALQAAAC0CAYAAAA9zQYyAAAAAXNSR0IArs4c6QAAIABJREFUeF7tnQmcHFW59p/3VM+SSSaTzJoEBNmRqCggGBQJchUiAQwhARLWhAQCqERBFlHnehFlERK4hC0sAiHLJBCN4IoJiBfx415RWfQqFyQImS0Jk2QyS1e9H+dUnepT1dXdM5nJTHdb/SNMd3V1VZ1z/vXUc96zEeJXnANFlANURGmJkxLnAGKgYwiKKgdioIuqOOPExEDHDBRVDsRAF1VxxomJgY4ZKKociIEuquKMExMDHTNQVDkQA11UxRknJgY6ZqCociAGuqiKM05MDHTMQFHlQAx0URVnnJgY6JiBosqBGOiiKs44MTHQMQNFlQMx0EVVnHFiYqBjBooqB2Kgi6o448TEQMcMFFUOxEAXVXHGiYmBjhkoqhyIgS6q4owTEwMdM1BUORADXVTFGScmBjpmoKhyIAa6qIozTkwMdMxAUeVADHRRFWecmBjomIGiyoEY6KIqzjgxMdAxA0WVAzHQRVWccWJioGMGiioHYqCLqjjjxMRAxwwUVQ7EQBdVccaJiYGOGSiqHIiBLqrijBNT0EDzUyhDF0Z1WiijbswWAuN0kTKj00nirm4LO8ZuQSddhN5/9eLmL6FsW1tlZTfbpXAScx3GGJ0nFtNTdknyZTFiRGfdA23bAXAh5ldBAt3+KEaPrMA5zPg0ET4JBx8MZL5RFAy8SMDzDuPRipn4fSEW0kCvedM5DSOpe8eJQogZzHwMgAkqi9KQpe1g/hML8RRg/2jcyu0vD/TcQ/37ggN6+xP4mOXgxwRMAGCpDAsXTLq2MBjdAO4pn4nLhzqTh/N870yvOsJKOP9JwGEASsLXwtE6LDd3EfirDau23z2c19/fcxcU0N1rcC0I1zFjRCZFzvigdAsuCca6MsKXaCb+2d/MKqT9uRGi+bVRFwrQzQBGZ7v2DFDLn3QBvIbL8NVxj2xvKYT0FwzQXU/gNsG4yAnDbCp0Jtent6e+/ysnccKI2fhHIRTSrlxj88zKe4lwDoDyvv4+LfvkBpL/8R+InKl1Kzrf6euxhmu/vAeaV8HqsXAVCN+RFiNNTcxSiAI6BLP/e8aT2yycWT8TsgJUNK/1k5GYOG70t8F83aAmimjVjvKO8/Z5SKp2/r7yHujetTiaHfyYgZqsMGfz0h7Uod/vJOCq8jNxR/4WT/+vrPmMkZ8noocBNIAHs3hph2BcXLuq49H+X9XQ/WIwUzzoV80M0fMEngdwZKTPy6bOmZTZvEoGyi3U00y0DvrFD8MBXXUeJSM5H/dPP6hQA29VbSs94t78DYHmNdDdj2MGgFWDDrMJO+P+EbNx4TDwN+inbDlz9JcBZ3H6gb1ijqxjaAT6FnYmom/Vrej4j0G/+EE6YL4DvZIZMyPTmkmdcymz/D64zxu9hC+MnoW/DFKeDsth3jmrsjbB/HOADsvaJpKm2FEIZIV7PY0sO7XugbZtw5LQHCfNW6C71mBfMJ4C4aC0NOSyGlGeORzpSH3uImBG+dn4ST4WUF+vqfnMyqNB+BExat3f5FJcQnaPnfH3r8OiKfWPdfytr9c2lPvlLdC9j2OSzXgayBBzzhHRCNiUdFUOlDczbqk4B1cOZcYP9rk2zRp9pmBeHjhuIBOyFbWEO9sVpb5koIcEjq9fvu25wU7DYBwvb4HeuQbHEfDrYAEZn8IFYChwGsxasEywvUPJfRlYM/IcnD4YGTpcx2g+s2oZEc8KqrORSX2tHGbdzz2ezfzZ8au2rx+utGY7b2EAnQlenbJsMAcrgO7DOOyzJdDnFjjQs8asJmC6uj1VAjNIbi4nYtISCTfHQO/Knewr9EBglid2tBR72hVhP5iKAehqD2id6DDYUrtMxe5rqaTbEZvFZ8ev2hordF+zUO6ngOYslsNUZ112YcUOwxz67Mq1+v/TFefj3/pzffm2b/OsutVEPD31+JGJ1bXjVELTlDsgGDnk21PsGOhdKP00oLN45jQbEaXCRvn65awBB94eOQcf2IXLzJuftJzdsB7gye4FOS63LBOolTkc+kn3XanEZAab5MGJP1u3fPszeZN440Ly1kN3PY4D4eCngArfpb+ifLPeFqXMIS8dtpkj56qSL9hX67l7bmV2qlyF1nevBjsq8aZqe+/7oNYEvJaA9YWxK7a+mY+ZlbeFyA9jZHcF1oIjrECuSqCh0EqkQoqttuny9I41cl6hA/1BTlUGbQU1+3etlwkq3Toz3PBOWkaoSqWJalBNGPRLe8eoL05Y905nDHQ/c6C7CVe9393i+4GfhZ+UIfEx4fVh9p7Cqjg1zN5f/3MS40ddik39vMS82P1vU/YvG1NHsu+yZzdcoOVnVvZDq7b33gzzBB5VZqUxlNEafcJVDcu33ZQXCY+4iLxVaAXfOtR2d+FFAHv7imo8KQPht5Dd8MvJFCQTZjMI4Jb3VaMuRd4WVDaANp330bMsJB9zvXMK5tR7qdYy8cbjyjEyLDIj05WaQf+wiY+YsHxbWwz0LuZA9xqcwQ5WhPpfpCrzoadoIAwbBbMsbx2L9srXU+lNlZdh/C5e5rD+rO2CQxcz48suwBJE+dcD2wfchNq7sx0D8EilDkItiKfVLt+2dlgTm+Pkea3QCrz1KO9pxV0MnKeq7FEhOgNc31aYAmQoc8BTy2Ol6k/bSOBTo76EP+dzgYWvrXXOpyqJe98EO9USYvYBtlNqbQDuKrUHvrJifYJa5uYddaM7rqA87joqk5P3QMuL7HgcNaVJPAGGHLHcL3U2gE01omkhMwICbMtwFK4avRC3FBLQ7fOOOYFt5wmwM0IOmZTqzBJYDa6GOQC1aUt0xcJThWil/k1PCU/b8+Ft7fmeNwUBtM7E7pV4wmF8AUCp76nD6qwhVeoTUOBAREs/nf19HIAYfxhVgc/QpYUxLItnzLDaqzbfCra/rFTXSbrqqxKX9Hyz/Gxul8DrjNGeSz+qdKa5Po6BnQJYU7d8qxybWBCvggKan8CYnd04nyD9IvYJQx2uCJrqnPbeqyP5dSWvjIkxb/Q1WFoIpdd28dQjkUz+BLDrAtBKgFnOqyMtiEyo/Kyhdi1HypqYkY+UOjD4DQH6/vbSqof3eejNvB5HaJZVQQGtL7z1flSOGoWr2cbFglHBQBkYFAA6IlrlC5OuL+mKvxkccJ/Wh49pxP/kM9R8/vnl7SVbnwHsI11YXbuh/iqldiFmH2S5TSbU+86HXYf65BPK6QW40ya6yyqjG/K1E3+2cilIoHWCVONLCY5nBx9lYCw7+AgxSvwOSQawDuNA2JjgW43oOpO2nr+0LJxd2Yi8nIvijfPPLx9Z1v0DgeQlClD1z4NZKrO/Taq0hNpuAXpfNWzJQQSn1mGnE7BfBiTIeBmMP5Sy2DDmseb/y+ebuWiBNhMmJ1bBISjDluiK7tZOlJaVY6STxOls4xa2kfDtphnhchXagU3Pjb2Rj83Hgm2/+IKFzMkbgWSJbyd8qCXQCuokUe8V3Nu12hK0Y2ep1QO8q5Izoqe01HJ6rfd2EpeU93Y7Iywev+WdbmpS4Y+CfhW0Qg8k5ztuwlQw5rGNY5BU6p6qT9kEdv89TbZ1efXtPXkxx1vHggUHJWH/gNk+SflgdUem7AVxciuj91lw8oHapb/60UDyp1B/+y8LtCywljsxqmIrJiV7sQQ29ncjWy7M6m+SGCw2clLcW3N31w25BirtLgh44cIRm3faXwc55wH2XoBt6cYTDTVz7xuC7EtsK/Fc/ZKmopo8pz/5WtBAS5vR+srI+pKSkrId6B0rY3nMcBKibLPd0518a+yO9r7MIdHciH1Le3AzHJrKNkqRFCmobQHYAuyIP7JtXVsC8epWjNm0u2v+m+fPr3JQOh7C+jyRmmByH7fpWodndGug3eNw8teOcC5tuOuxnN635ZLGUQBGsZUcSXaiUgXqnJ6kEKVtZWXoGX1b45bhunH7A26mfQsS6LfPrawpSeICED5MTB9hcJXqZgoQMXod4HUi6gScvwgSTwr0PluzbOfb2TLslUaUTtgubmabLmWbLFephdc9Qv4lCTU4Kd4kh16EI94F0bOwyzfVN70zKANG2+dcNImE9UFHWJ8ipgMhcARIjE3VCoxuoQps2wY7d25qf+/KiU1NPdnS13bpN48SsI4HeBLAcjrdBgB7SAVQ8WZBrzGwHUx/T1j0y+4kflK/pLHglL6ggN50zqh6YYtrGfyVjIUX7O2od3sPwNL62m3fwB3oyaZA7V8pWYUkZvgwO1KhZbd2qdKqe7t6D7a8vwmAE95MtSU3gCxmLnUcJ7Gee/GCXV5qXNGe6npKRzgHCIemkVVSIoSsm1oLiRIVIAsgAVJ/5SyJwr1+9V4XlavQROww2Wtq7rwret6S93/X2Ngovv0mSjdX2D8EvPlN/OMYTa7y0OZ2L9cIfOnYWmspNTZmvVkGQ1kH6xgFAfTm+WOrenf0nkWgLzPjQ1kTHw20/oms5i/iBD+UaXpYZlD7JWXrYeNYBbUcdiRhllCrkK38LP9ZLtTyHyTQ0vDI6Zf15xKAEt4/+b7EAzUBiNR3JOT+FiDkvvK9UH9JQazBVlQbHRWUUj9Yc9ftczLlxZbLG8fY3fZlRLgajJFZOzmoc0UcSQb2iWSFeBH1VKyuvvdqKQx5/cp7oPmchpEtdqecIPBkf4LzbFmaHWj5SxkWaIUjjmlY+d7rUYdqmz/iKLbpcTBNcHtkSrA9mFVnNpltEuaEC7aEVcIsP0uIFdQ5gPYhTriga7B9lZZgS4X21FkrKMn+WfzXHtFzwoQ774ycDnjrgsZ9bdjPqgkb3bste68dEYGB7lJKJK+gl8HPgKzpNXc0duQz0XkNdOvZlQexQ2sZODj3TEBeNucGWpdHs8N82fgV21dHFVDrBSNvhUMLlc3wldm1GyyLWKszSzX1YJbsKKD1vxJDeUuh1NhXbW9fIX+vt2u1liALkDCA1gpNhATRrKolPwhOKuMlYvOCb01xmG8lknlmvDKVtGk3wpMIBmyIzAT6S4nlfHH04uv/mq9Q5y3QzedV7UdJOVEjy6UU+k5r34GWx+wA6JqG5R1LwgW05fwxY3pt509w8AHTarAa+SwVW/6T/lkCaULsvdfbpL2Qaqwth7IWxj8JtFJrD2ZPoX0v7Su0K7MEPFl9z21TI2/CS75xlmCSafEWAzKKNxvQUQdTMKdnJhP+kADPGHPH9ZFPt+EGPS+Bbp1TW8ndPS9E++UcxPYPaFlm/7Qsmla7rOP/hQtj01lV3xNQHtRVZgWzVGcNtARVAmkCrT20hNa0HZ61UDC7gCuwhawE6m1SkTXcruVQXtqDmoFuIRJHVN99S1pDT+uljQcKx14H8IGRUEVU+rJakSgy9DbCa9TVM6n63hvzzlPnHdDts6tHJzkpVWZ29rs9A7n9BVqdhH/ZsHz758Pnaz6jaj8isYEd7OlObOhWEH2FVl5ZA+3ZBr9S6EFuKrLcV1f+tEorG+KptPTMCnY32uGCbEAN+iVR2YwokNoXfPNnAJ+QMc+igO6Paqfvuxqw5uabp847oDedPeYUcvgxgEfmfnxF0LtLQCt2rmx4bFugc//WWVVje3oTjzNjsqvMht1QtsODT0GtlVlv86yGimhoO5FI+Wjltz01VlEN/TsNtQ7b6cqhFHNxZ/W9iy4L50vrguuuFMgxHjINaBXBSM/ibMoc9OQ7HOJZdYuv/3Huchq6PfIO6OZZo9cCdGrfKoGDp9Lvt8ZtJceeGF4Yp+X0utuZ8SXfaqj4lgezCrG57xWQynp4f/VnqcjKQ6cqfimLobcbQCuV9p4C/nsXbibn1Lr7/jMAUPuFjXuiJPlngMdkDGVkVOI+AJ3dejxes/g/pg8drrnPlFdAvzt79CcEk2x1c0ek5JzjOGKfXVVoNxi3sH759sCaKy2n1Z3BECt8dZYQ60qhBk8ptOd//bCd9sU6vuwBraIa5jbPcqiIhmc1AkB7N5Bczqqcx49asiQw1cLmBddeyUxyqgeRMdac0T+HKn7hqIb/2cjU4LYep7yytu6mq/Jm8vO8Arpl1pgHGHxB8D7sC6Ghffryk8ibnZe1JbfPmdgEv2Vs07SGqQRrnXtveTCrv17l0G8IkdsMNdZK7XlkF1YNuanIpkqHlFnBkwrd1T6wJFBe78xvrCgTvbIi+Nlgw0socX2tEJpHzwizCbc6z201i6//am7tHJo98gZot1nbeof16rBp6c9FqfF9rl0z5C0Dr1kjyo4yR2q0n7bHnkmbNrqPcwOwANyy4qYV1rQcXgugr7zed4GKoFZl3ewdthv6RgJqH7o7UF4b5zZWV5T0vOEvrNlXcOUhw/uGSQjAHb5BUuaGwc01i7/rr7E+NNhmPkveAP3u7LFTLPBPmGVMLNMrF6ne97l2y5LrNlAXnkil+dS9ZA3KqxSGoPbsgeuhU03XSq2VBw42abuf3e3qJjBvBGU79M0hv0uF7OT5ax+6J1BeHQuuO6iXndTaMP63oWKN9MHGxv7A7PUAM7LQcRLOxNoffC8v1qjJG6BbZo85jxkPphpps1GZ6buBA83s/Nu4FTvkUhj+q/mUfbwDa5U2oZYQu/0uXKhNpTYbTMyQnBEdMaGWQMswnbIx3jk01ABqf3hfoLzaL7r2JhmdCdyfueBV6pzFkmRSZr+7h5EVXiCzFzy1ftENcmLNYX/lD9BnjbmN3X6/xmsXoR6AQhPhxvrHtl0dAPrkfV2FVi/T12p/q0H2esrpqIbnr1Nx5ZRfDvSs824IdTN4zd2uhdG97Nxz1z58fwTQHAI6okjVpgyKnOabNbDyCzfZaUcMHsqJgY64j1tmjVnEQIZuoTkUOXwTDABoQNzcsPy9r+tD8pT9y1oS3JXy0BEq7TeEuGD7Sh1oJDEUWrUGanuhG1E8+6EU271p/FZCj6rahx+QP/JTt3nBNV5IMYvi6q/M+7FPcIc6+EUqu7oU2d3l3Npbb8iLFWbzRqHbZlUvcsjr5+zmU1RPgohbIapxZSBEB4Fu/uL++yFJf08BrUvWa/jwQ3eGHzahVn00NKy6gUU3cZt+2agMei2E2kO7hUR4s6Jk5BH33utPY9t28dVSstO7kEY2mHhFnabIbl4HKonqwRC0FhltjXu871bfesPgri2+i+Ylf4A+u3qRw0bH/YFA7f121/IkBPTUAw8F8FLQcmiV1hbBCOcpH00RKi1/Y7YGpiBP2YtUc7du9nbF1D2f4N6qmmXL/O6b7RdffSuAhWnpzNYCaH6XptopsCOBTvPengkjLB77gxtCdnHXcn+gv8oboFtnV9/EMCs4ZgXPfZ/S3SgFDoftdkWlFTgBy/HOFz60t0X8pgmWm+kGfCGVdpvBdQd9z2qYPtnvyJ/ax7UXRh9o9d6D2YOwtmdngpqa/KkG2i/6+k0gSl9fMQ1owwj7JR6xTYt4AHTTfss81b9LVSsIFAMdvhNbz6k9mR1HDr03brJdhLq/Cm0uX8Z0c8NKw0PPmGG1dL4sBwX4SulX1nTFzYQ1EHYzrYbRpO2D6ym8jmxoqxGoDKY6+NctezhUKfy6nM/aBTqgvJkqhuH9vFLwBw+4+W0EVoI1woBdSZUgCVo89uZYoQNMyzh0gsRPmJX0pS3I7cpzLqUOh+36oNLhtfhCQMuzNp90SCjK4VkO3QHfVGtPnV0bIYE1PLQJsq/IqfGDqrezH7LzzuHTRRvrlj+yl5lpSqF9oM1vwqEJU41DXjqkxv59oV2Vvo/14SOgJuLFY2/+fmw5zCJ4d3bdlATJhhXVUcL7yrQRwW3R9qOfQEcsLMnAbeNWdASacpunTvwjGB9Ni3TI0vdVWtsMHUc2Qnpm3wzTVvjQp+yGC3UazHLbLXUrHg3Yi/aLrrgJMCyH77dDymsquA9wBNiae/WV56d9gLW/Dt3b6mol0DfGQGcGOuiYA4D7JOsoiKnCYaDDxwmpWLSA/0/Dio7DzT1bpn74K8y0yLcdejR2QJk1hB7QfmTD9MWeGkcptRrX594Errqbz375nfWJuhWPyOU5/JcLtFHvSGvODptiw3KYYHsRDdfHe8Ca702V9mHXN42yKIvH3hgDHbAczbPrpxE5a3wPbYCb2lEDK/9q+xGmMvsqTv6xsqxp3bCiI2BCm0/5cAOSYqM7EtZUZXk0o1XPswyBCp6vzgpKowXQU/Bwq6BnMcwYNBH9pcZOHkqhuTfa538tvaUwcCOYAIdsiHq6pKAM/8x/UGiYJfT+/mZIj8FEt9d8/6bMU0sESnr3foioPezeE2Y6etvZdYsc1bASjlZEqLXvp6Og7gvQUTNzeDX494dK33Vwh9XY6M9hivWTJycOGbllFRjT4CupB7NKUAhqs5LnNaD4UQ//hgj/xrAZnkJ7Ss0gWlR78MFXUGOjXlxDnXXzRQvvZMYlqRZFDahRrH6Fz5jbw9+m93ftRMA/+yDLm0LDrNU7WCYEPM0Q06tvHP4hWXkBNM8/vKS1c+N9UOuohPxzQIBTymyuQB+uKgbXrAjfEFLcsyfbYRw5fmVwjGHzSYeeBgjZGjYiFQYw/W5KcZUPNoZQBd6nheZMv2w0d3t0CRIdcJxptU1Nvw6Lweb5X2lhUJ273ZyMxrAr2ler04QsiFHxS4tsmOqtgVb7a3XWERFp/eiFTuw8ac/v3TnsS1bkBdBvn7tHTTknn2TgKFd8zZUxw/38PagDS5GF2hXDw/EDqp87ycQ0s37le01hgFpOOux1Bu+bqggaQPtASQ9tDp8Kwa2e29p6mPbF6LcR7GW3un7Vqhnha3l33sKJpXJuZ5PEtPdREJtKHboPDMBTdVNDlRXMKbV2T6e29ZJIfGjM9TcP+0jw3KU7BA6k7Zw9j3JgryfwCB/NjFBroE3lDVmPgQDtHqppY1XH7PBEj/888aMHWYmS3xKoJmUotTK7oLgjVzQ0nq3wIyHp1iTYAUkD7oFItMkWyUnjV6xNW4a47cLLriai7wWVOcpW6CeAoeIB1ZaOJuSn/ftUw2xYDnUY+RttReR3aqaSGWOuXxQ5x8kQIOSfIi+Abjlvj9vI4cvNZXtTy/oa4PreWc/LFg7lmZVGMxv1fjnm1UzZm5csp2RqbVP7P9NU+guHzWRhyW6uFcEwngurH3YL9JbLALKv5BIO48ZQ0Ij3HNB541avTpvneePcudUVVP4EA5/xIyKm5fA7OPVDoX1LosN1HsQiqMruaVyIXRWXqy0puJ8b+53b1Splw/kadqDfPW+viQl2Xk6tuaZ9sheWM5XaBFotWKhh76NCZ/POoWAJE505bsV7K8OF03rKpyptp2cxgS6Iiku7Ci1fupVQv5dZHeqrEdUimAovPACR+Ep9U/pcz21zLzoeRGsAURUZ5vPj4/0FOnXpHqRpFcJImIULtQN7Sk3jkp/9ywLdOuegSiR3PgZgqr9sb2gpq5RSa/U1IA4B7vfPi7QcfVZnt6mA8da4Ve+5SzKHXu1TjhqdTOBbYNkxSMmhB6tUL9OCGKNOwhVFM2bm/8ZVagZuTZR3/3vNsp9GziPXNmfeayA62IyuuKNftK3Qcez0/iDuTKZegrz3qcZIs3XfsBvqnpQ2QyuzodAKZv+7n1WVdc2kqx4YtkGzw6rQLefvM4OYHwZzub/wemhtYwWpCbmpymHF1l1Oo4Duszp7WcIk46vXNThbvh+19oicbL3txU/OcUA3A+RNISBDX9qAejD5HZdCtsKkyHvPQJfFYtG2qrH/vs9DD6UtpSbDhx/ZZ58HQXS2O9dHqlLpN7UrSI3Iif9ew54em04HOlQRlCCre1PbC++vD7OjgAc5W4mcM6u+cd/Ph0ulhw3ozXMPOCnZ6zxExLXurOLaahiLQXqLrQdU2rcGJugp1XYZD/kHdVNkSGpg1xTMXvHL2eyn163auj5TATWfNOloCPE1ZkwlUKnfqKKtgxm3DvhkAzyQw0QbiHBP/Zp1qzKdq/WCs88iWHeBXKsRCXV4pIsGPDIere8JHc4zYs7qQWOE6EyFduH1VNuH2f0snNecZOeUsdc9Fjkz6u4GfViAbp1z0EFweAPA48zFtlPvdSTDhdtVaSOU51L7dwFnZaqlIdDmkDanh2PzIQSaFsjQSJhdlN3Knbw36JWGps0fzlYQquFlVM8niKxrAZoa8NYZgdaKjY0MccPGunfvP+Le/5bLq0W+Ws4969OCaD3IktMvGXFu3flJ98H2VNsHWEdaVHpeIcKPXO8gO04ZnlnZCuOzcGSuH07EJ/oVQR9kV6FJ2C70UqmFnITd/ctkb7TZPrrmqmVZV03YHXAPOdCtcyaeAse+EWBvilwNq7mOsQwDOb9jdl4H+HUw/7fsBNxbVvLcB+5/e/NAM+LdWaOPJIf2EeCjmdW0s0cAVO1WMgMwexKGl4nFOXUTW/9ERgti1HW0nvTpwxniUBJiEoMOgEWVJimy7uSw+CsIzUz0pJNM/G7CunX+KJTwMeXyx5tH4HSH8SiEC7Pqb+1D7Q/d2sYQ/ytE4g8M/Nli8SYs6ninfcx/TWwa2Az83NgotvRuOZqI5NP0FLb4ABLOh4icGg20gltZEPnXhrDsDZaDcyu+tmLjQMurP78fMqBla2B7b++FIOcmsDPKXbI3FdFwV3VScD8qgCWlVvffR+29aQs1qgnKd9tLTg7p9PSOZ2F9/n0Pe7Wc5Fxmij/TqDqzmlTmXZusOROa3u1zLX7jCZOqy0aXebNAyeNUgLu7ub7DbqcNG/qUrtbZpz4MEieDxBh/sK0aYa6HbCXkcR4lTtyctMrbG5Yubt5tmaXyhWnbtZdV2yPEnkIkz2Wyv6rUWcGc9FTbhRpW8nVKJOdWXrLumd15TeaxdzvQEuQ2Tu4DmxYQ+HLTYvhQMycZzq9J4Jq6B/8+bEsSv3la7fgRCVt2HT0fLGq1XqemCiEIEo8lUfLdcU1vvba7VouSDnXzWSd+Epb4hsPWSam5O1IDaYkSnSDxX4LFV6sfeuhgVhCBAAAPIklEQVTPQwVM+DzN372wocyylwjhnMTCLiOl0EkFtHpv2e0QPXewZS+v5K1v0EWZbdVgpGG3At12wSePgkieDXamAvzB9NCcXESd4TBfZffwAxOW/2/bYCRqoMdomVF9IhPdRUwfNGGWMWZZ32SIfwgSzwgSa2ua/rF2EMGm9rOO/zdmzHIgppCwGsx1V/xJHCGaWVjX1P9wuWzgGfbXO43zK0aN6vw8C2cxUXIvCbQLtgs3UVKq95sk7J9A9P5i5IW/W7e7LrpfQKvlh9+bVPbuDrmQVPBVkiy3ehNdZSU8ohrcO1+AP8fMHw3aCsNmqOXEnG4QX173wKt3764E7upxN8+YsJeN5FMOY6Ku5El3La1IYCIY99MDTCWP9ybohfJksrera2zGyp15PWWjE4luJ1mKrpK6klLrAoZ1ZXDmpNTocL2YECC2W2wdXb2sadhUOVOebrl9+sctB+tIJPdQMEuQpVJLxZar3nqqTZR82xE9qwWJ1cnSzr9WOk4PdnSmLNgEyIXmGHi7h2b2b7nmnEC3XfzZPWy798OCaJKA9L6Qo6DdhWj8F4OYaxmOFw0wOxDpUIIZmtPema6pccYuooc2pMVcdxXEwfxdy4y6jzGslWAcqGH2K41m/ww9GbqqUIp/MNEbqUiH2aQdfi/2AIn9IfukqvCaOWGNMa1BqgL4lgWaVb3sx78dzHQO5rG2L/7i8bCSP2ZhVyhPLZXasyG+astqEXmWhHol6H8H2W9L6EmGauXNwI7NsF8hwVvgOP8HgbdGnLV1Q65rzQp06/xjbiLGPABlqtukemkYg0C7FTrze7NfRRhqVbu47s9vjLnxuD5WjnIlZHd8L71s6/RxMxi00lTpQL8LH2Yz5uX37jGa3sxmb7M10WwgCY76TlX8vJEslvWNmkee/J5aCCuPXx13njiXRHKpC7MHqARYKbWEWVYgHZB8L7fJ/aQQy236verV5+4HOL2qRx85r9vAN0eeuS3jOuaRQLfPO2a6Q3QzyeV4M/ZcC+epVGANdAh8v9FEbnfkIf+ni7o/94H7XxlwCG4oyrV5+h7Sq57vdgs1YFXzSprwyqsJbzO/D01ToJvM1THN2LLRtzo14uWluuW/+PhQpHeg5+D7T6nc0bttLcj+rA7luXB78CqY3aiIUmPlKtyYtvLb6jtvCWjVuGOsoOs29jztsHP1yLM6A0PS5BdpQLdf9Jn/cBiXEyDXhI5odQtDq5OvbUZOqG0mXFK754vvr1CaGhUy0Ezcnb9vPqW+gUpLXwNorNvPw+hVFwA6SpkzAa37f+hm6ohJZvQYQ9A220kcOq7pF3Lq3IJ4bbv7U2eQhWUgx/Jth1JkDbMGXHLj2hLVMOMpdQpqowXZh1s2/PJbRHTXiJk75GTv/ssHWq2gevGxl4H5B96SqKm9+qTSpsXIBLXCoQ1dYr+aZS/k9QKOZiatn4zEIbUfWEnAaX6lMA1krQ9GXw51kBDQZl9pv1OT0fcishOTaHqlmWflsz0L32VbHpw8psTuep3IrnbV1qsgKvX1rIiyF1qJtd3wvteWQz32vVZgdRyjOR7c44Avq5jZtVTbMB/olnmTPybIeRKArGOmvwJQm3Yj6r3pp8Nw0+21S1/IiwGV/ZG6TaftPVcI3MWMksBUA6nunh684fbkDH7a7MRkHsOYrNG7GXYycE7Dqt/IAcQF9dqx9PAlEM4C1wt7Fb5ImKXV0NbDbT5P1dW892kwy6xwpEv5m4A9o/TM3j9q+YBqXq1ufo4Zn8yaYwOCWoHNtUtf0CVeUIXTPGPvSeTgKQaN0f08Uk3aWhe0jZBJ08kMA62/Cw2/ygA1A22W7RxTu+b5vJhQvD+F1vHgRw62QK+5FUDPF+uoR0CZ5VFTFUNX0cNWw/usO0x5qq0Wiib+r/JXe46RFlaVROv8z3ztfc8cWNJs11U6pMiBiiK9WLv0+U/0J1PyZd+/Tdl/dFVF8lWA9nCvSYMafp9JocOQm0O1MkDvdjD6W33T89GLaeZL5mS5js4fHtIKdmrdES66sudZDRXVCFX4fBuiATbg9mF2vwsFexaUn9F9N3XMn1zbA5ZhkKMDUwhkusg+qbQJdapiyeB1dUt/d0oBlEPkJbZO3+dvDOwfHE+od9UqHQY6m1rr6IZ5U6TdKN+sX/276ws1z3b88MCniHiKO7hWVwBd3+zCrC2F55XNbQEf7Q/IjYBZ9cj8VTn1nk6b5n/mIwnQs6n1oXOEOLMNQE0Ljwb9NQFX1tz3fO4nQZ6WXvPp+32TmL+TrtBhIDOptglrhCVJ62kPOIyvjlvz+9vyNEtyXlbnw/utBbG37qSEWkYzdEXPBNod+ZIa6OGNV9TWw//OVGaDL+KtlKBjqHX+5G+/L92N6VeWBeysUIfU2T8wy6ne59Xd/9ulOXMhT3fYNH3fhQSSczJ7o/nNqGcmCxKKXQfsium9DduhNrvfEXBx3eoX78nTLMl5WZ2P7H0zgCs0rAFVVr5aK7OGOSKqkRNmNwryfiji29Q+f/IKBp8xMKCjIE6/IdhBYQM9bf+FRKyATlUMTcsRBlR/p8cWhpU7rNjhG0S249BxdatfzNnkm5OsYdphxyN7XkiE+5TnNcB048xRMBtgK/uhrYb73vXNpjKnBnYw0wpqn39sMvPagJnU1sudNKXODnaxAJ0d5jC05mcPWH+yx7Cqp/+WUXJow5oX/jRMPA74tDsfGX8hBCmgg/8knd6IFzOi4T/+zKiGC76bexpm7cmNbYRuapt/bC7TnD1RkVBHg10MQAuCazkCLxPMPgDtN65EKbbe5v7tFmUVH2h6fueAyRqmA+x8pOFCCKnQHhNmpCIcnlNJNobaGSG6VERDgxzdFtIHoHOotPo60z0R2J4UEOdX3/fssmHK2wGfdtO0/RemA23aDH2KKMDDSm3OBpr5hqhf8wfThww4DUN9gJ2P1V4IpvtceTXsQth++FEQj5lMvtkHXqckyB61zTtWankfMy2XmGf+nsGtRDi59t7nXhjqTB2s87VM3//jYBgjatI9r3uuXEAHVdj9SfSNUb/mpT6WzWClcnCPo4AGuwrtQ2rC7cWntYIH9gtFNAIwR7AmOze1zT/u4fcHop7jPxKypicH0P5NE3UybASsz9feu6HgWrzMLGk5bX/5TNRm2PgqCu5sUZAMam5MuMigHzWseemLg4vY0B6te3nNNAcsn8pq3sK0f6HGElPJgzYjy6h+70Zhxs+l5VgA0JJUMvsCbR/2CdkQBv5Uu3XcYeYqTkObtYNztuZp+z1LRN4cblGqms12ZNo/WtFJ0BV1q/8oO4sV7Ktr1ej9HVs8TcBemS1HsNHEbQX01dGLkYaiG1rRfSujBvBeQ+3zjpvIgp8Bo6bvUPcBaPVUSe3ngObW3/fsAwVbMt6Ft56239cYJNc2MfqkhF1Bf3y1esZ6Rw8o+nbbESePX/tSwYbsdFnvXD7mtwCnWqLNjkbKO5sWJByai6oEevv76q7O1CuYJ1HrnE9VipKSVcw4MQhbX6Dtyz7qqO+UlfHHKu/4TWuhA90yfd8DAOspsGwCN2E0U5YJ6PD+mSyJinP/vtSyp1Q1FcYgiGzlumNF1WGCnf92sytcMUzBHLAYat/QPOGmagdhlhn287ISnqFydPO8Y6c4RE9FX1QuaHN9Lztj09fq7nkmItxVeHhLvWibfuAtzOytlJWpztYXqDMru8Ni7rgn/ljwT7SUSlcuBTlz/RKP6DXnfqejHJlg9ubVC6FDEDPLZthNfo62XXTsnWC6JB2x3MAGLiR0AAb/UTjW1JqlG4Z8WqjddbvwjENKW+3epwF8OmLQj3fabECbSh1RmST8on7NyyfsrusfjuPuXFa+NyxLiuYhKZV22UpTZtWKaMCtQQ+rspcQZlo5YqZzZuD5t3XBp8cmncSDYJw6qFCz+FztfRt+NRyZuDvPKRe1F0KsY+BD0efJVgHMBLTa/jKDTm14/M//tzuvf6iP3dgIccUBIz9nJfhnZuUwM8xhoMPKrIWWflTGPIdmQo1PDTzz2i467niAHwVj3EChlh3TYVmn1921fsimgRrqQmo5/aAZcFSMtSr93Nli1HrvMPT0HoQzr371q2nruwx12nbX+XauKj+WGasJXBuMZHgAB8J4+iqibIZaFuN3NmFGxXT4T/80A9g677hjifjO99cZmTgAqDtBPKtm/G/WFcpA2F0twOZpB3zu/Y693yJlP8xXJqCj1ZlBz4HpOw1PvPzLXb2WQvidnKyo8+CKky2yl6di09lgNvts+Cm0GbwmaeFLlaehJVOu+9s7Lj2+prfXXgvQkQw2JhsMPwbSsrCXmX5fd9+GUOEWQlbv+jW2nvah8Uz29wCcAVZzmIRXuQwd3IddzkXbBcKqCsFXj2p6ddOuX0Vh/VIOyu5pKn2eGYepQdmRrYC6g5KfNllT7LId+vrIMxwpummvrM2qrfOOO0UIzHaYjyFgfOrXaRXFVwH+NZF4prqy9Kd0yy92FFb2Ds7Vtkw78NMQJFclOIpBR0a3KKq517vA9JIgPA+bl9Wt/Ysb0voXe7WswqgqlJ7oMJ9AcI4D0X7BUVP+ClubHeBVAq2F7awrPxP/mymrsgItf/TG+ZPLy8mutBLWHiCcTiyXXlN9DxiW8yws+8USm3ZWtY3vKPRWwMHgiSdPTmze4+0KZ5s1ihLiEJvl8CPjlZD+UbxhlfZ0Vv9zz86+Tqs7GNeWr8d48R6UHD4WlTuBEQlRcoLjsLK7zE4XJZz7ywjbYWEnnYqca7fkBDpfMyG+rjgH+m054iyLc6DQciBW6EIrsfh6s+ZADHQMSFHlQAx0URVnnJgY6JiBosqBGOiiKs44MTHQMQNFlQMx0EVVnHFiYqBjBooqB2Kgi6o448TEQMcMFFUOxEAXVXHGiYmBjhkoqhyIgS6q4owTEwMdM1BUORADXVTFGScmBjpmoKhyIAa6qIozTkwMdMxAUeVADHRRFWecmBjomIGiyoEY6KIqzjgxMdAxA0WVAzHQRVWccWJioGMGiioHYqCLqjjjxMRAxwwUVQ7EQBdVccaJiYGOGSiqHIiBLqrijBMTAx0zUFQ5EANdVMUZJyYGOmagqHIgBrqoijNOTAx0zEBR5UAMdFEVZ5yYGOiYgaLKgRjooirOODEx0DEDRZUD/x/MtDZUvdtMZAAAAABJRU5ErkJggg=="/></svg>`,
	"jina": `<svg viewBox="0 0 420 420" xmlns="http://www.w3.org/2000/svg"><image width="420" height="420" href="data:image/png;base64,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"/></svg>`,
	"voyageai": `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><title>Voyage</title><path d="M5.407 0v.066a.974.974 0 00-.048.245c-.011.11-.016.208-.016.295 0 .339.043.715.128 1.13.097.405.274.912.531 1.524l7.125 16.366L20.011 3.39c.161-.404.333-.846.515-1.327.182-.48.273-.966.273-1.458a1.406 1.406 0 00-.096-.54V0H24v.066c-.204.207-.45.578-.74 1.114-.29.535-.606 1.195-.949 1.982L13.095 24h-1.287L3.075 3.965c-.204-.47-.418-.923-.644-1.36-.214-.437-.418-.83-.61-1.18-.194-.36-.365-.66-.515-.9A5.666 5.666 0 001 .064V0h4.407z" fill="#012E33"></path></svg>`,
	"amazonbedrock": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><defs><linearGradient id="lobe-icons-bedrock-_R_0_" x1="80%" x2="20%" y1="20%" y2="80%"><stop offset="0%" stop-color="#6350FB"></stop><stop offset="50%" stop-color="#3D8FFF"></stop><stop offset="100%" stop-color="#9AD8F8"></stop></linearGradient></defs><path d="M13.05 15.513h3.08c.214 0 .389.177.389.394v1.82a1.704 1.704 0 011.296 1.661c0 .943-.755 1.708-1.685 1.708-.931 0-1.686-.765-1.686-1.708 0-.807.554-1.484 1.297-1.662v-1.425h-2.69v4.663a.395.395 0 01-.188.338l-2.69 1.641a.385.385 0 01-.405-.002l-4.926-3.086a.395.395 0 01-.185-.336V16.3L2.196 14.87A.395.395 0 012 14.555L2 14.528V9.406c0-.14.073-.27.192-.34l2.465-1.462V4.448c0-.129.062-.249.165-.322l.021-.014L9.77 1.058a.385.385 0 01.407 0l2.69 1.675a.395.395 0 01.185.336V7.6h3.856V5.683a1.704 1.704 0 01-1.296-1.662c0-.943.755-1.708 1.685-1.708.931 0 1.685.765 1.685 1.708 0 .807-.553 1.484-1.296 1.662v2.311a.391.391 0 01-.389.394h-4.245v1.806h6.624a1.69 1.69 0 011.64-1.313c.93 0 1.685.764 1.685 1.707 0 .943-.754 1.708-1.685 1.708a1.69 1.69 0 01-1.64-1.314H13.05v1.937h4.953l.915 1.18a1.66 1.66 0 01.84-.227c.931 0 1.685.764 1.685 1.707 0 .943-.754 1.708-1.685 1.708-.93 0-1.685-.765-1.685-1.708 0-.346.102-.668.276-.937l-.724-.935H13.05v1.806zM9.973 1.856L7.93 3.122V6.09h-.778V3.604L5.435 4.669v2.945l2.11 1.36L9.712 7.61V5.334h.778V7.83c0 .136-.07.263-.184.335L7.963 9.638v2.081l1.422 1.009-.446.646-1.406-.998-1.53 1.005-.423-.66 1.605-1.055v-1.99L5.038 8.29l-2.26 1.34v1.676l1.972-1.189.398.677-2.37 1.429V14.3l2.166 1.258 2.27-1.368.397.677-2.176 1.311V19.3l1.876 1.175 2.365-1.426.398.678-2.017 1.216 1.918 1.201 2.298-1.403v-5.78l-4.758 2.893-.4-.675 5.158-3.136V3.289L9.972 1.856zM16.13 18.47a.913.913 0 00-.908.92c0 .507.406.918.908.918a.913.913 0 00.907-.919.913.913 0 00-.907-.92zm3.63-3.81a.913.913 0 00-.908.92c0 .508.406.92.907.92a.913.913 0 00.908-.92.913.913 0 00-.908-.92zm1.555-4.99a.913.913 0 00-.908.92c0 .507.407.918.908.918a.913.913 0 00.907-.919.913.913 0 00-.907-.92zM17.296 3.1a.913.913 0 00-.907.92c0 .508.406.92.907.92a.913.913 0 00.908-.92.913.913 0 00-.908-.92z" fill="url(#lobe-icons-bedrock-_R_0_)" fill-rule="nonzero"></path></svg>`,
	"antling": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M9.797 6.282a.451.451 0 01-.336-.315 1.019 1.019 0 010-.505c.156-.86.3-1.725.501-2.577.14-.7.42-1.367.823-1.96.305-.431.75-.746 1.262-.89.877-.217 1.24.629.937 1.348-.259.593-.877.914-1.334 1.348-.835.795-1.096 2.14-1.336 3.212a.427.427 0 01-.186.277.437.437 0 01-.331.062z" fill="url(#antling-g0)" transform="translate(3)"/><path d="M6.334 4.672c.33-.121.682.146.946.297.278.145.587.219.901.214.231.01.466 0 .688.018 4.098.176 7.484 3.22 8.05 7.237.565 4.016-1.852 7.859-5.745 9.134-3.894 1.276-8.153-.38-10.126-3.935A8.339 8.339 0 013.133 7.081c.348-.278.716-.53 1.102-.755a8.404 8.404 0 001.318-.79c.28-.243.45-.742.781-.864zm4.406 2.15c-2.841.003-4.898 2.533-4.628 5.642.27 3.109 2.781 5.641 5.613 5.665 2.832.024 4.932-2.512 4.658-5.644-.273-3.133-2.802-5.666-5.643-5.663zm.357.57a4.707 4.707 0 013.304 1.446 5.703 5.703 0 011.643 3.49 4.841 4.841 0 01-1.141 3.705v.015a3.923 3.923 0 01-2.808 1.303 4.664 4.664 0 01-3.367-1.387 5.678 5.678 0 01-1.71-3.518 4.832 4.832 0 011.14-3.753 3.923 3.923 0 012.813-1.3h.126z" fill="url(#antling-g1)" transform="translate(3)"/><path d="M2.346 2.054a1.26 1.26 0 01.384-.594.842.842 0 011.165.11c.694.82.169 2.078.142 3.02.013.805.208 1.597.57 2.318.084.134.147.279.186.43a.539.539 0 01-.3.577c-.345.17-.568-.19-.709-.446-.324-.6-.617-1.216-.877-1.846a8.698 8.698 0 01-.618-1.987 7.523 7.523 0 01-.051-.37 3.717 3.717 0 01-.024-.34 2.506 2.506 0 01.132-.872z" fill="url(#antling-g2)" transform="translate(3)"/><defs><linearGradient id="antling-g0" x1="31.373%" x2="61.365%" y1="95.551%" y2="-.348%"><stop offset="0%" stopColor="#06F"/><stop offset="20%" stopColor="#1677FF"/><stop offset="100%" stopColor="#04A6FF"/></linearGradient><linearGradient id="antling-g1" x1="4.366%" x2="94.359%" y1="65.982%" y2="32.918%"><stop offset="0%" stopColor="#06F"/><stop offset="20%" stopColor="#1677FF"/><stop offset="100%" stopColor="#04A6FF"/></linearGradient><linearGradient id="antling-g2" x1="56.255%" x2="45.986%" y1="99.257%" y2="1.384%"><stop offset="0%" stopColor="#06F"/><stop offset="20%" stopColor="#1677FF"/><stop offset="100%" stopColor="#04A6FF"/></linearGradient></defs></svg>`,
	"bytedance": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M14.944 18.587l-1.704-.445V10.01l1.824-.462c1-.254 1.84-.461 1.88-.453.032 0 .056 2.235.056 4.972v4.973l-.176-.008c-.104 0-.952-.207-1.88-.446z" fill="#00C8D2" fill-rule="nonzero"></path><path d="M7 16.542c0-2.736.024-4.98.064-4.98.032-.008.872.2 1.88.454l1.816.461-.016 4.05-.024 4.049-1.632.422c-.896.23-1.736.445-1.856.469L7 21.523v-4.98z" fill="#3C8CFF" fill-rule="nonzero"></path><path d="M19.24 12.477c0-9.03.008-9.515.144-9.475.072.024.784.207 1.576.406.792.207 1.576.405 1.744.445l.296.08-.016 8.56-.024 8.568-1.624.414c-.888.23-1.728.437-1.856.47l-.24.055v-9.523z" fill="#78E6DC" fill-rule="nonzero"></path><path d="M1 12.509c0-4.678.024-8.505.064-8.505.032 0 .872.207 1.872.454l1.824.461v7.582c0 4.16-.016 7.574-.032 7.574-.024 0-.872.215-1.88.47L1 21.013v-8.505z" fill="#325AB4"></path></svg>`,
	"microsoft": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M11.49 2H2v9.492h9.492V2h-.002z" fill="#F25022"></path><path d="M22 2h-9.492v9.492H22V2z" fill="#7FBA00"></path><path d="M11.49 12.508H2V22h9.492v-9.492h-.002z" fill="#00A4EF"></path><path d="M22 12.508h-9.492V22H22v-9.492z" fill="#FFB900"></path></svg>`,
	"doubao": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M5.31 15.756c.172-3.75 1.883-5.999 2.549-6.739-3.26 2.058-5.425 5.658-6.358 8.308v1.12C1.501 21.513 4.226 24 7.59 24a6.59 6.59 0 002.2-.375c.353-.12.7-.248 1.039-.378.913-.899 1.65-1.91 2.243-2.992-4.877 2.431-7.974.072-7.763-4.5l.002.001z" fill="#1E37FC"></path><path d="M22.57 10.283c-1.212-.901-4.109-2.404-7.397-2.8.295 3.792.093 8.766-2.1 12.773a12.782 12.782 0 01-2.244 2.992c3.764-1.448 6.746-3.457 8.596-5.219 2.82-2.683 3.353-5.178 3.361-6.66a2.737 2.737 0 00-.216-1.084v-.002z" fill="#37E1BE"></path><path d="M14.303 1.867C12.955.7 11.248 0 9.39 0 7.532 0 5.883.677 4.545 1.807 2.791 3.29 1.627 5.557 1.5 8.125v9.201c.932-2.65 3.097-6.25 6.357-8.307.5-.318 1.025-.595 1.569-.829 1.883-.801 3.878-.932 5.746-.706-.222-2.83-.718-5.002-.87-5.617h.001z" fill="#A569FF"></path><path d="M17.305 4.961a199.47 199.47 0 01-1.08-1.094c-.202-.213-.398-.419-.586-.622l-1.333-1.378c.151.615.648 2.786.869 5.617 3.288.395 6.185 1.898 7.396 2.8-1.306-1.275-3.475-3.487-5.266-5.323z" fill="#1E37FC"></path></svg>`,
	"hunyuan": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><circle cx="12" cy="12" fill="#0055E9" r="12"></circle><path d="M12 0c.518 0 1.028.033 1.528.096A6.188 6.188 0 0112.12 12.28l-.12.001c-2.99 0-5.242 2.179-5.554 5.11-.223 2.086.353 4.412 2.242 6.146C3.672 22.1 0 17.479 0 12 0 5.373 5.373 0 12 0z" fill="#A8DFF5"></path><path d="M5.286 5a2.438 2.438 0 01.682 3.38c-3.962 5.966-3.215 10.743 2.648 15.136C3.636 22.056 0 17.452 0 12c0-1.787.39-3.482 1.09-5.006.253-.435.525-.872.817-1.311A2.438 2.438 0 015.286 5z" fill="#0055E9"></path><path d="M12.98.04c.272.021.543.053.81.093.583.106 1.117.254 1.538.44 6.638 2.927 8.07 10.052 1.748 15.642a4.125 4.125 0 01-5.822-.358c-1.51-1.706-1.3-4.184.357-5.822.858-.848 3.108-1.223 4.045-2.441 1.257-1.634 2.122-6.009-2.523-7.506L12.98.039z" fill="#00BCFF"></path><path d="M13.528.096A6.187 6.187 0 0112 12.281a5.75 5.75 0 00-1.71.255c.147-.905.595-1.784 1.321-2.501.858-.848 3.108-1.223 4.045-2.441 1.27-1.651 2.14-6.104-2.676-7.554.184.014.367.033.548.056z" fill="#ECECEE"></path></svg>`,
	"tencent": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M9.976 1L24 9.8l-10.587.015L10.723 23H5.489L8.18 9.8H3.244L1 5.4h8.077L9.976 1z" fill="#0052D9" fill-rule="evenodd"></path></svg>`,
	"baidu": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M8.859 11.735c1.017-1.71 4.059-3.083 6.202.286 1.579 2.284 4.284 4.397 4.284 4.397s2.027 1.601.73 4.684c-1.24 2.956-5.64 1.607-6.005 1.49l-.024-.009s-1.746-.568-3.776-.112c-2.026.458-3.773.286-3.773.286l-.045-.001c-.328-.01-2.38-.187-3.001-2.968-.675-3.028 2.365-4.687 2.592-4.968.226-.288 1.802-1.37 2.816-3.085zm.986 1.738v2.032h-1.64s-1.64.138-2.213 2.014c-.2 1.252.177 1.99.242 2.148.067.157.596 1.073 1.927 1.342h3.078v-7.514l-1.394-.022zm3.588 2.191l-1.44.024v3.956s.064.985 1.44 1.344h3.541v-5.3h-1.528v3.979h-1.46s-.466-.068-.553-.447v-3.556zM9.82 16.715v3.06H8.58s-.863-.045-1.126-1.049c-.136-.445.02-.959.088-1.16.063-.203.353-.671.951-.85H9.82zm9.525-9.036c2.086 0 2.646 2.06 2.646 2.742 0 .688.284 3.597-2.309 3.655-2.595.057-2.704-1.77-2.704-3.08 0-1.374.277-3.317 2.367-3.317zM4.24 6.08c1.523-.135 2.645 1.55 2.762 2.513.07.625.393 3.486-1.975 4-2.364.515-3.244-2.249-2.984-3.544 0 0 .28-2.797 2.197-2.969zm8.847-1.483c.14-1.31 1.69-3.316 2.931-3.028 1.236.285 2.367 1.944 2.137 3.37-.224 1.428-1.345 3.313-3.095 3.082-1.748-.226-2.143-1.823-1.973-3.424zM9.425 1c1.307 0 2.364 1.519 2.364 3.398 0 1.879-1.057 3.4-2.364 3.4s-2.367-1.521-2.367-3.4C7.058 2.518 8.118 1 9.425 1z" fill="#2932E1" fill-rule="nonzero"></path></svg>`,
	"cohere": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path clip-rule="evenodd" d="M8.128 14.099c.592 0 1.77-.033 3.398-.703 1.897-.781 5.672-2.2 8.395-3.656 1.905-1.018 2.74-2.366 2.74-4.18A4.56 4.56 0 0018.1 1H7.549A6.55 6.55 0 001 7.55c0 3.617 2.745 6.549 7.128 6.549z" fill="#39594D" fill-rule="evenodd"></path><path clip-rule="evenodd" d="M9.912 18.61a4.387 4.387 0 012.705-4.052l3.323-1.38c3.361-1.394 7.06 1.076 7.06 4.715a5.104 5.104 0 01-5.105 5.104l-3.597-.001a4.386 4.386 0 01-4.386-4.387z" fill="#D18EE2" fill-rule="evenodd"></path><path d="M4.776 14.962A3.775 3.775 0 001 18.738v.489a3.776 3.776 0 007.551 0v-.49a3.775 3.775 0 00-3.775-3.775z" fill="#FF7759"></path></svg>`,
	"stepfun": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M22.012 0h1.032v.927H24v.968h-.956V3.78h-1.032V1.896h-1.878v-.97h1.878V0zM2.6 12.371V1.87h.969v10.502h-.97zm10.423.66h10.95v.918h-6.208v9.579h-4.742V13.03zM5.629 3.333v12.356H0v4.51h10.386V8L20.859 8l-.003-4.668-15.227.001z" fill="url(#lobe-icons-stepfun-_R_0_)" fill-rule="evenodd"></path><defs><linearGradient gradientUnits="userSpaceOnUse" id="lobe-icons-stepfun-_R_0_" x1="1.646" x2="18.342" y1="1.916" y2="22.091"><stop stop-color="#01A9FF"></stop><stop offset="1" stop-color="#0160FF"></stop></linearGradient></defs></svg>`,
	"upstage": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M19.763 0l-.373 1.297h2.594L22.354 0h-2.591zM16.192 2.27l-.376 1.298h5.52l.37-1.298h-5.514zM12.897 4.54l-.376 1.298h8.166l.37-1.298h-8.16zM2.85 6.81l-.377 1.298h17.565l.37-1.297H2.848zM3.884 9.081l-.376 1.297H19.39l.37-1.297H3.882zM4.088 24l.376-1.297H1.866L1.5 24h2.588zM7.662 21.73l.376-1.297H2.515L2.15 21.73h5.513zM10.957 19.459l.376-1.297h-8.17l-.366 1.297h8.16zM21.005 17.189l.376-1.297H3.812l-.366 1.297h17.559zM19.967 14.919l.376-1.297H4.461l-.366 1.297h15.872zM18.786 12.649l.376-1.297H4.26l-.366 1.297h14.893z" fill="url(#lobe-icons-upsate-_R_0_)"></path><defs><linearGradient gradientUnits="userSpaceOnUse" id="lobe-icons-upsate-_R_0_" x1="11.927" x2="11.927" y2="24"><stop offset="0" stop-color="#AEBCFE"></stop><stop offset="1" stop-color="#805DFA"></stop></linearGradient></defs></svg>`,
	"poolside": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><g clip-path="url(#lobe-icons-poolside-0-_R_0_)"><mask height="24" id="lobe-icons-poolside-4-_R_0_" maskUnits="userSpaceOnUse" style="mask-type:alpha" width="24" x="0" y="0"><path d="M24 0H0v24h24V0z" fill="url(#lobe-icons-poolside-1-_R_0_)"></path><path d="M24 0H0v24h24V0z" fill="url(#lobe-icons-poolside-2-_R_0_)"></path><path d="M24 0H0v24h24V0z" fill="url(#lobe-icons-poolside-3-_R_0_)"></path></mask><g mask="url(#lobe-icons-poolside-4-_R_0_)"><path d="M6.742 22.786a11.93 11.93 0 01-5.232-4.963 11.98 11.98 0 01-1.463-6.886.975.975 0 011.943.173c-.178 2.005.246 4 1.226 5.769a9.968 9.968 0 003.526 3.685l4.586-9.405c-1.795-.598-3.29-.338-3.425-.312l-.058.012a.972.972 0 01-1.054-.576c-.24-.448-.96-1.544-1.834-1.97-.873-.426-2.218-.289-2.651-.195a.977.977 0 01-1.087-1.38C4.117.792 11.315-1.686 17.262 1.215c5.946 2.9 8.422 10.093 5.529 16.038l-.01.02c-2.903 5.94-10.095 8.414-16.039 5.514zm6.338-10.773l-4.586 9.405c4.629 1.73 9.896-.192 12.304-4.558-.338-.524-.932-1.275-1.62-1.61-.888-.434-2.19-.292-2.637-.198a.989.989 0 01-.616-.055.984.984 0 01-.49-.473c-.028-.058-.739-1.438-2.355-2.51zM5.81 6.56c.747.365 1.356.944 1.81 1.49 1.406-2.15 3.314-3.774 4.787-4.82a20.81 20.81 0 011.66-1.067A10.078 10.078 0 003.882 6.077c.617.042 1.297.174 1.929.482zm12.671-2.243c.09.624.152 1.294.182 1.965.083 1.801-.021 4.296-.844 6.722.686.018 1.484.14 2.214.495.652.318 1.198.8 1.628 1.28a10.082 10.082 0 00-3.18-10.462zm-5.394 5.46a9.522 9.522 0 012.984 2.287c1.075-3.493.606-7.402.215-8.85-1.381.584-4.75 2.62-6.84 5.618a9.515 9.515 0 013.64.944z" fill="#4137FF"></path></g></g><defs><linearGradient gradientUnits="userSpaceOnUse" id="lobe-icons-poolside-1-_R_0_" x1="6.75" x2="5.625" y1="20.55" y2="20.55"><stop></stop><stop offset="1" stop-opacity="0"></stop></linearGradient><linearGradient gradientUnits="userSpaceOnUse" id="lobe-icons-poolside-2-_R_0_" x1="6.825" x2="7.2" y1="11.85" y2="11.137"><stop stop-opacity="0"></stop><stop offset="1"></stop></linearGradient><linearGradient gradientUnits="userSpaceOnUse" id="lobe-icons-poolside-3-_R_0_" x1=".975" x2=".975" y1="20.512" y2="10.912"><stop></stop><stop offset=".105" stop-opacity=".9"></stop><stop offset=".904" stop-opacity=".04"></stop><stop offset="1" stop-opacity="0"></stop></linearGradient><clipPath id="lobe-icons-poolside-0-_R_0_"><path d="M0 0h24v24H0z" fill="#fff"></path></clipPath></defs></svg>`,
	"kwaipilot": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M11.765.03C5.327.03.108 5.25.108 11.686c0 3.514 1.556 6.665 4.015 8.804L9.89 8.665h6.451L9.31 23.083c.807.173 1.63.26 2.455.26 6.438 0 11.657-5.22 11.657-11.658S18.202.028 11.765.028V.03z" fill="url(#lobe-icons-kwaipilot-0-_R_0_)"></path><path d="M4.123 20.489l6.362-13.046c.017-.036.035-.073.055-.11l.086-.18h.005a6.697 6.697 0 015.913-3.551c2.784 0 5.171 1.7 6.184 4.116-1.622-4.485-5.92-7.69-10.963-7.69C5.327.028.108 5.247.108 11.685c0 3.514 1.556 6.666 4.015 8.804z" fill="url(#lobe-icons-kwaipilot-1-_R_0_)"></path><defs><linearGradient gradientUnits="userSpaceOnUse" id="lobe-icons-kwaipilot-0-_R_0_" x1="13.469" x2="12.557" y1="4.823" y2="21.302"><stop offset=".313" stop-color="#9EC0E0"></stop><stop offset="1" stop-color="#fff"></stop></linearGradient><linearGradient gradientUnits="userSpaceOnUse" id="lobe-icons-kwaipilot-1-_R_0_" x1="13.739" x2="5.647" y1="4.229" y2="17.386"><stop stop-color="#fff"></stop><stop offset="1" stop-color="#BCD5EC"></stop></linearGradient></defs></svg>`,
	"aionlabs": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M12.038 0c.656.037 1.24.24 1.754.658.026.021.108.095.249.222a.043.043 0 00.02.01c.035.01.063.008.084-.004.204-.117.42-.163.648-.14.185.018.402.024.506.038.231.03.437.095.617.193.077.042.192.116.346.22a.044.044 0 00.021.008c.048.004.085-.027.128-.028.043-.002.078-.022.127-.027.302-.034.598-.029.889.016.142.022.28.073.41.134.403.19.733.444 1.036.762.295.31.513.665.653 1.063.066.187.102.433.127.562a.112.112 0 00.007.023c.052.113.108.235.17.365.133.281.18.553.227.9.004.03.015.069.033.115a.084.084 0 00.02.032l.098.09c.203.184.365.402.486.652.114.238.129.477.124.734-.005.212-.065.366-.14.583a.087.087 0 00-.004.041c.015.102.022.168.02.196-.004.085-.014.22-.03.404a.913.913 0 01-.054.245c-.228.599-.712.911-1.328.995a.357.357 0 00-.083.04.027.027 0 00-.005.01c-.008.029.01.072.008.112-.006.09-.022.209-.05.354a1.495 1.495 0 01-.797 1.09c-.187.1-.388.159-.602.176a.045.045 0 00-.041.046c.003.088-.027.154-.027.239a.555.555 0 01-.017.149c-.013.046-.01.099-.017.147a12.685 12.685 0 01-1.58 4.786c-.108.189-.231.381-.37.577a.067.067 0 00-.012.05c.072.427.162.844.27 1.251.1.375.232.788.582 1.001.67.408 1.4.74 2.133 1.051.003 0 .005.002.006.004a.016.016 0 01.004.013 21.907 21.907 0 01-.837.946 12.565 12.565 0 01-1.826 1.567 7.999 7.999 0 01-2.835 1.24.05.05 0 01-.02.004.348.348 0 00-.129.022 3.537 3.537 0 01-.513.04c-.164.004-.33.012-.494.023h-.039c-.012-.005-.018-.005-.02 0h-.404c-.01-.005-.016-.005-.018 0h-.05a17.276 17.276 0 01-.373-.025 3.11 3.11 0 01-.37-.049c-.754-.153-1.466-.4-2.129-.801a4.34 4.34 0 01-1.277-1.172 1.223 1.223 0 01-.23-.537 2.325 2.325 0 00-.035-.199l-.03-.233v-.006c.005-.09-.026-.197-.03-.283a18.36 18.36 0 00-.184-1.215c-.014-.07-.014-.152-.037-.225a.107.107 0 01-.004-.037.3.3 0 00-.025-.136.066.066 0 01-.005-.027c.002-.097-.033-.196-.038-.282a.15.15 0 00-.016-.062.034.034 0 01-.004-.022.235.235 0 00-.008-.101c-.022-.081-.018-.155-.043-.228a.097.097 0 01-.005-.035.355.355 0 00-.02-.131.113.113 0 01-.006-.036.512.512 0 00-.026-.154.085.085 0 01-.004-.032.242.242 0 00-.023-.122.03.03 0 01-.003-.01l-.012-.126a.072.072 0 00-.005-.02c-.02-.052-.01-.103-.025-.153a.537.537 0 01-.019-.129.135.135 0 00-.008-.042c-.023-.06-.023-.13-.037-.204l-.062-.333a.384.384 0 00-.042-.117.026.026 0 00-.015-.012 2.23 2.23 0 01-.748-.41c-.358-.297-.522-.673-.602-1.12-.028-.159-.165-.329-.223-.436-.08-.151-.13-.312-.147-.484a.03.03 0 00-.004-.011l-.008-.013a.02.02 0 01.002-.024c.035-.042.03-.144-.04-.151a.032.032 0 01-.02-.011c-.198-.228-.403-.482-.495-.74-.06-.166-.1-.342-.123-.527a7.032 7.032 0 01-.032-.4c0-.007 0-.014.003-.02.05-.135.07-.292-.019-.416a.146.146 0 01-.024-.055l-.076-.388a1.661 1.661 0 01.276-.89.022.022 0 00-.004-.028C3.42 10.05 3.008 9.254 3 8.414a3.12 3.12 0 01.083-.809c.1-.388.293-.728.577-1.02.19-.197.388-.337.604-.481a.082.082 0 00.034-.088l-.028-.112a16.806 16.806 0 01.006-1.152c.012-.194.086-.42.161-.626.27-.738.767-1.38 1.473-1.74.163-.083.27-.123.356-.24.125-.17.29-.353.493-.55A2.224 2.224 0 017.912 1c.118-.022.261-.022.392-.035.036.016.06.01.07-.018a.137.137 0 00.024-.014c.163-.121.303-.225.42-.31a2.794 2.794 0 011.433-.537c.151-.012.255.004.42.015.011 0 .022.002.032.005.082.023.15.017.234.035a.278.278 0 00.114.01 4.76 4.76 0 01.836-.15h.151zm-7.43 6.65c.16-.21.318-.398.487-.53a1.78 1.78 0 011.467-.355 7.966 7.966 0 01.501.11.011.011 0 00.007-.017 1.536 1.536 0 01-.136-.62l.018-.112c.043.401.188.752.434 1.052.225.276.51.45.85.521.276.058.57.072.884.043a.239.239 0 01.098-.008 1.728 1.728 0 001.265-.679.014.014 0 00-.013-.016l-.439-.048a2.548 2.548 0 00-.426-.157c-.13-.034-.279-.037-.408-.06a1.03 1.03 0 01-.85-.833c-.03-.299.029-.63.235-.853.088-.095.167-.174.238-.237.053-.046.027-.096.039-.15.02-.097.042-.195.064-.292l.17-.32a.01.01 0 00-.011-.016 1.23 1.23 0 00-.853.562c-.202.31-.294.708-.18 1.064v.003a.005.005 0 01-.005.003.004.004 0 01-.003-.003 1.297 1.297 0 01-.103-1.041c.146-.414.576-.746.985-.884.11-.038.243-.054.399-.048a.029.029 0 00.021-.009l.206-.214c.197-.207.444-.375.744-.504a.462.462 0 00.083-.048.01.01 0 00.001-.005v-.005a.718.718 0 00-.265-.128c-.442-.1-.854-.08-1.235.06a3.034 3.034 0 00-.87.49.014.014 0 01-.014-.005.014.014 0 01-.002-.007c-.001-.01.003-.02.013-.034.155-.22.327-.397.515-.532.485-.347 1.094-.411 1.667-.26.094.025.182.062.265.11.077.046.158.098.243.156a.145.145 0 00.077.025c.202.01.407-.106.451-.318a.256.256 0 00-.002-.141.052.052 0 00-.014-.02.257.257 0 01-.079-.12c-.027-.104.022-.238.148-.233a.37.37 0 01.145.038c.155.074.192.323.177.474v.003l.003.003.003.001h.004c.218-.082.442-.086.647-.09a.018.018 0 01.013.006.017.017 0 01.004.006.018.018 0 01.001.007v.208a.012.012 0 01-.003.008.013.013 0 01-.007.004c-.2.023-.384.04-.563.113a1.725 1.725 0 00-.796.633 1.682 1.682 0 00-.168 1.596 1.74 1.74 0 001.146 1.015c.306.08.625.087.957.021a1.137 1.137 0 00.324-.12l-.002-.002h-.001a1.242 1.242 0 01-.953-.4 2.157 2.157 0 01-.119-.136v-.002h.001a.857.857 0 00.884.071.587.587 0 00.256-.22.023.023 0 00-.005-.018.022.022 0 00-.007-.006c-.49-.246-.702-.724-.656-1.261a.092.092 0 01.024-.054c.013-.012.022-.013.028-.004a.541.541 0 00.029.158c.15.382.41.647.781.793.385.152.788.15 1.21-.005.085-.031.17-.076.252-.134a.738.738 0 00.258-.31.421.421 0 00-.016-.396c-.137-.201-.314-.24-.53-.113a1.6 1.6 0 00-.093.057.57.57 0 01-.383.09.788.788 0 01-.62-.421.672.672 0 01-.064-.478.46.46 0 01.232-.297c.085-.049.162-.065.23-.049.002 0 .002.001.003.002l.002.003v.006a.984.984 0 00-.17.316c-.06.224.007.402.204.533a.366.366 0 00.367-.012c.082-.05.13-.137.187-.203a.419.419 0 01.325-.145c.473-.008.833.362 1.01.765.06.196.09.396.088.601l-.037.321c-.08.13-.142.268-.185.412a.713.713 0 00-.037.263.696.696 0 00.27.456h.004a.006.006 0 00.003-.004v-.003a.978.978 0 01.003-.507c.011-.04.053-.132.127-.278.254-.321.56-.41.958-.421a.01.01 0 00.008-.004.01.01 0 00.002-.004V3.87c-.03-.233-.04-.439.05-.647.315-.737 1.163-.68 1.74-.34a10.893 10.893 0 01.38.234.013.013 0 00.008-.003.013.013 0 00.004-.006v-.008l-.05-.156a1.989 1.989 0 00-.982-1.05 1.77 1.77 0 00-.687-.161.009.009 0 01-.003-.004.008.008 0 010-.004v-.005a.296.296 0 01.263-.145.01.01 0 00.01-.01.01.01 0 00-.002-.006 1.726 1.726 0 00-1.252-.128.032.032 0 00-.025.033c0 .005.002.01.004.014l.092.159a.035.035 0 00.036.017c.238-.036.437-.05.648.075l.001.001v.004l-.003.001a1.802 1.802 0 00-1.33.792.355.355 0 00-.066-.115.035.035 0 01-.008-.02c-.006-.106.071-.21.139-.293.097-.12.208-.22.333-.302a.025.025 0 00.009-.032.786.786 0 00-.197-.265 1.4 1.4 0 00-.684-.416c-.481-.13-.921-.074-1.319.167-.143.088-.31.245-.42.328a.123.123 0 01-.115.023c-.301-.092-.606.003-.838.213a.829.829 0 00-.284.616.024.024 0 01-.018.023c-.282.082-.615.27-.714.562a.846.846 0 00.043.656l-.056.206a1.238 1.238 0 01-.186-.265.989.989 0 01-.008-.84c.099-.22.31-.424.571-.334a.047.047 0 01.02.013l.05.057a.021.021 0 00.035-.005.198.198 0 00.016-.058c.02-.14.043-.248.07-.324.166-.474.579-.832 1.09-.841.033 0 .065-.01.093-.028l.286-.184a.015.015 0 00.005-.005.016.016 0 00-.002-.02c-.715-.757-1.754-.97-2.726-.611a.137.137 0 01-.083.004 2.267 2.267 0 00-1.77.228 2.006 2.006 0 00-.297.198l-.48.411a.035.035 0 01-.028.008c-.119-.023-.198-.049-.302-.043-.179.008-.335.04-.47.097-.416.174-.769.45-1.057.83a2.2 2.2 0 00-.45 1.08c-.006.07-.015.154-.026.25a.052.052 0 01-.022.037 2.019 2.019 0 00-.419.359c-.208.255-.377.535-.421.836-.016.109-.03.218-.04.328a.21.21 0 000 .04l.027.347c0 .004-.001.007-.004.01a.015.015 0 01-.01.005.3.3 0 00-.142.051 1.658 1.658 0 00-.57.725c-.045.105-.198.49-.126.582a.038.038 0 00.027.014.054.054 0 00.032-.008.523.523 0 00.188-.17zM8.98 3.668a.36.36 0 00-.107.111.052.052 0 00-.008.02c-.048.263-.041.514.02.753.146.579.706.929 1.278.982.293.027.576-.01.85-.11.13-.048.24-.12.355-.174a.007.007 0 00.003-.003l.001-.004c0-.002 0-.003-.002-.004a1.379 1.379 0 01-1.182-1.36 2.047 2.047 0 01.193-1.147c.089-.174.194-.337.315-.489a.103.103 0 00.018-.034.01.01 0 00-.001-.008.009.009 0 00-.008-.003c-.642.08-1.233.63-1.331 1.272a.02.02 0 01-.015.016 1.15 1.15 0 00-.379.183zm-4.4 1.847c.084-.114.18-.219.285-.314a.123.123 0 00.039-.085c.013-.143.02-.248.024-.315.074-.429.26-.8.561-1.115.109-.113.224-.194.356-.267a.037.037 0 00.02-.033 1.79 1.79 0 01.119-.705.019.019 0 00-.026-.024 2.57 2.57 0 00-.842.719 3.172 3.172 0 00-.43.783A3.024 3.024 0 004.5 5.611a.008.008 0 00.012 0l.067-.097zm11.885-1.111c-.176.137-.252.305-.228.505a.724.724 0 00.13.31c.198.267.46.426.785.478.436.07.812-.028 1.129-.294.178-.15.305-.338.38-.567.049-.147.063-.313.08-.494a.076.076 0 01.063-.068.276.276 0 01.123.014c.426.135.667.582.762 1.007l-.408.037a.011.011 0 00-.007.003.012.012 0 00-.003.005v.007l.005.005c.154.094.282.28.263.467l-.048.458c-.018.148-.01.266-.013.445 0 .008.001.016.004.024.051.164.162.275.33.14a.504.504 0 00.186-.32c.117-.352.089-.677-.083-.975a4.19 4.19 0 01-.148-.275.061.061 0 01-.005-.036c.04-.239.034-.475-.019-.708a1.937 1.937 0 00-.3-.66c-.207-.297-.518-.546-.871-.578-.38-.035-.763.162-.9.535-.088.246-.041.47.043.697a.019.019 0 01-.01.024 1.078 1.078 0 01-.604.096.68.68 0 01-.528-.353.012.012 0 00-.01-.002.012.012 0 00-.005.002l-.093.071zm-1.349.67c-.393.525-.99.84-1.648.84-.157 0-.347-.017-.486.073-.106.069-.222.142-.348.22a2.5 2.5 0 01-1.256.382 6.572 6.572 0 01-.444-.005c-.12-.005-.206.01-.283.097l-.383.43a.175.175 0 01-.034.03c-.124.082-.28.198-.413.26-.091.043-.256.12-.362.191a1.33 1.33 0 00-.524.665c-.01.029-.052.146-.123.353a1.437 1.437 0 01-.375.573l-.326.19a.024.024 0 00-.01.033c.014.028.041.09.08.184.153.37.1.81-.166 1.115a.83.83 0 01-.374.209c-.455.108-.84-.228-1.022-.611a.006.006 0 00-.004-.003h-.004a.006.006 0 00-.005.007c.018.092.041.199.07.322.028.12.059.212.092.275.079.149.154.295.225.44-.042.242-.223.288-.424.205a8.751 8.751 0 01-.565-.258.41.41 0 01-.15-.186 4.892 4.892 0 00-.142-.428 1.055 1.055 0 00-.622-.593c-.038-.014-.078-.02-.119-.028l-.002-.01-.029-.476a2.415 2.415 0 01-.002-.182c.001-.178.052-.355.185-.475a.482.482 0 01.2-.108c.466-.028.491.45.768.719a.02.02 0 00.032-.007s0-.007-.003-.02c-.049-.324-.103-.597-.328-.834-.105-.11-.246-.157-.423-.141-.397.049-.572.345-.623.714a2.57 2.57 0 00-.016.564c.006.12.02.242.039.367.032.203.075.433.13.691.041.193.088.365.14.517.083.24.2.469.353.689.127.182.288.341.484.476a1.28 1.28 0 001.191.165c-.002-.003 0-.004.004-.002a.008.008 0 01.006.007c.046.336.118.703.217 1.101.045.18.093.326.144.441.167.457.41.864.727 1.22.267.299.57.567.907.806a.17.17 0 00.09.055c.032.04.058.068.08.083.458.314.933.58 1.426.8.392.175.644.282.757.32.275.097.521.174.74.234.298.083.63.13.994.145.513.02 1.077-.093 1.382-.554.324-.492.08-1.097-.374-1.393a1.532 1.532 0 00-.519-.255 1.788 1.788 0 00-.638-.06c.064-.117.112-.192.144-.224.252-.262.62-.159.936-.094.23.048.447.013.417-.288-.017-.153-.101-.249-.241-.318a2.22 2.22 0 00-.663-.203.877.877 0 00-.255-.001c-.093.014-.221.029-.385.046a.687.687 0 00-.2.047.523.523 0 00-.168.116c-.088-.025-.154-.047-.19-.121a.126.126 0 01-.008-.096c.075-.155.19-.23.348-.225.014 0 .028.006.038.016.173.167.38.097.583.028.188-.063.384-.075.572-.027.123.031.263.1.393.135.08.021.145.026.194.014.12-.027.18-.113.177-.256a.648.648 0 00-.174-.145.095.095 0 01-.034-.033 7.996 7.996 0 01-.13-.212c-.079-.137-.21-.191-.356-.226a.543.543 0 01-.286-.157.012.012 0 01-.003-.007v-.009c.128-.247.402-.369.67-.346.067.006.18.043.34.113.093.041.231.094.413.16.263.095.587.109.763-.153.1-.15.123-.258.13-.457.058-1.624.1-2.745.124-3.365.008-.212.032-.394.148-.554.154-.214.386-.262.634-.27.112-.003.185-.007.219-.01.309-.038.42-.286.404-.568a1.228 1.228 0 00-.606-1.003 1.726 1.726 0 00-.404-.187 3.697 3.697 0 01-.537-.2 2.442 2.442 0 01-.358-.264v-.005a.007.007 0 01.005-.003h.006l.198.09a.828.828 0 00.492.051.387.387 0 00.3-.274.373.373 0 00-.084-.328c-.158-.199-.362-.32-.616-.495a2.037 2.037 0 01-.313-.31 1.848 1.848 0 01-.28-.49.006.006 0 00-.004-.001l-.004.001a1.674 1.674 0 01-.243.53zm3.913.447a.309.309 0 01-.06.12 2.166 2.166 0 01-.246.252 7.216 7.216 0 01-.271.204.868.868 0 00-.305.353l.002.004c0 .002.002.003.003.004a.01.01 0 00.005.002c.367.03.761-.09.862-.488a1.19 1.19 0 00.022-.455.007.007 0 00-.009 0 .007.007 0 00-.003.004zM3.285 8.786A2.5 2.5 0 003.92 10.1c.065.068.137.125.215.173.021.02.04.026.056.017a2.18 2.18 0 00.346-.223.033.033 0 00.013-.025v-.091a.068.068 0 00-.062-.068c-.372-.032-.685-.313-.798-.654A2.554 2.554 0 003.605 9l.019-.163a.008.008 0 01.015 0c.037.239.139.432.306.578.115.1.315.134.418.004a.753.753 0 00.152-.332.064.064 0 00-.025-.063 1.915 1.915 0 01-.114-.093.493.493 0 01-.042-.725c.366-.41.997-.45 1.438-.136.12.086.198.13.3.228.064.061.142.127.233.198.231.178.484.237.78.224.432-.019.793-.256 1.009-.633.074-.13.152-.344.248-.474a.915.915 0 01.507-.347.007.007 0 000-.008.97.97 0 00-1.392.08c-.134.102-.264.2-.422.232a.49.49 0 01-.54-.22.315.315 0 01-.051-.186.008.008 0 01.012 0c.205.277.51.103.554-.183a.66.66 0 00-.105-.471.978.978 0 00-.407-.357c-.48-.22-1.095-.012-1.445.366-.049.053-.141.161-.276.326-.091.11-.24.231-.385.243-.152.012-.305-.067-.337-.227a.555.555 0 01.012-.266.01.01 0 00-.01-.007.713.713 0 00-.175.124c-.559.525-.751 1.319-.597 2.074zm3.225.788c.02.07.048.133.086.19.076.113.161.211.256.293.138.31.512.505.808.256.16-.135.206-.403.154-.593a.637.637 0 00-.544-.46 2.678 2.678 0 00-.519.016c-.003 0-.007 0-.01-.002L6.39 9.07a.01.01 0 00-.015.004 1.6 1.6 0 00.135.498zm-2.281 1.288c-.19.273-.248.65-.095.952.076.149.178.24.306.273.146.037.277-.03.393-.203a.74.74 0 00-.034-.48l-.027-.07a2.8 2.8 0 01-.159-.758.02.02 0 00-.01-.016.021.021 0 00-.01-.002.02.02 0 00-.01.003c-.132.081-.25.181-.354.3zm.112 2.45a1.767 1.767 0 00.334.456.023.023 0 00.026-.007l.084-.099c.216-.088.439-.122.668-.1a.589.589 0 01.177.084c.22.144.378.255.526.428l.003.002h.004a.007.007 0 00.003-.003 1.064 1.064 0 00-.756-1.222c-.07-.07-.143-.144-.217-.222a.94.94 0 00-.196-.17.49.49 0 00-.252-.057 1.956 1.956 0 01-.168.023.785.785 0 01-.381-.085.008.008 0 00-.007.004 1.758 1.758 0 00.151.968zm2.146 1.906l-.004.039c.022.303.057.598.107.884.039.408.08.75.126 1.026.252 1.516.412 2.487.481 2.913.03.186.071.528.122 1.027.03.284.075.477.22.685.533.757 1.37 1.296 2.238 1.593.911.342 1.859.455 2.844.34.345-.033.69-.097 1.031-.194.279-.079.556-.178.832-.298a.523.523 0 01.08-.036 1.05 1.05 0 00.08-.034c.306-.147.602-.302.89-.464a2.335 2.335 0 00.271-.185v-.006a.01.01 0 00-.004-.005 4.242 4.242 0 01-2.835-.888 7.214 7.214 0 01-.744-.69 28.211 28.211 0 01-1.274-1.44.04.04 0 00-.02-.013.064.064 0 00-.014-.028l-2.395-2.897a9.254 9.254 0 01-.589-.805 4.565 4.565 0 01-.616-1.382l-.158-.647a.021.021 0 00-.024-.018.67.67 0 00-.48.313c-.135.208-.203.44-.204.697 0 .21.008.377.026.5 0 .004.002.007.004.01.005.006.007.007.009.003zm-1.488-1.204c-.184.263-.064.57.165.755.052.042.083.057.152.037.299-.09.57-.137.869-.03h.003c.002 0 .003 0 .003-.002a.006.006 0 00.001-.006 1.869 1.869 0 00-.304-.479c-.138-.179-.437-.434-.677-.416a.258.258 0 00-.212.14zm.967 2.238a.806.806 0 00.399.092.016.016 0 00.016-.015c.024-.267 0-.533-.07-.796a.016.016 0 00-.016-.011c-.196.01-.385.033-.569.066a1.173 1.173 0 01-.4-.448h-.004a.008.008 0 00-.005.002.009.009 0 00-.002.004c-.063.464.268.888.651 1.106z" fill="#081A2B"></path><path d="M11.736 3.877l.084.234a.026.026 0 01.002.009l.011.142a.036.036 0 01-.042.039 1.168 1.168 0 01-.415-.148c-.028-.027-.056-.029-.089-.054a2.333 2.333 0 01-.174-.142.024.024 0 00-.01 0l-.368.04a1.682 1.682 0 01.168-1.595c.194-.285.459-.496.796-.634.18-.073.362-.09.563-.113a.012.012 0 00.01-.012v-.208a.018.018 0 00-.019-.019c-.204.004-.428.008-.646.09a.007.007 0 01-.01-.004V1.5c.015-.151-.021-.4-.177-.474a.37.37 0 00-.145-.038c-.126-.005-.175.13-.148.234.01.04.037.08.08.119.005.005.01.012.013.02a.256.256 0 01.002.141c-.044.212-.249.327-.451.319a.145.145 0 01-.077-.026 4.579 4.579 0 00-.243-.156 1.036 1.036 0 00-.265-.11c-.573-.15-1.182-.087-1.667.26-.188.135-.36.313-.515.533-.01.013-.014.024-.013.033a.014.014 0 00.008.012.014.014 0 00.014-.002c.261-.21.549-.373.864-.489.381-.14.793-.16 1.234-.06a.717.717 0 01.265.129.01.01 0 01.001.005.01.01 0 01-.005.009.467.467 0 01-.08.044c-.299.129-.546.297-.743.504a37.931 37.931 0 01-.215.221.029.029 0 01-.012.002 1.124 1.124 0 00-.4.048c-.408.139-.838.47-.984.884a1.297 1.297 0 00.107 1.044.005.005 0 00.003-.001.004.004 0 00.002-.003v-.002c-.115-.355-.023-.753.18-1.064a1.23 1.23 0 01.857-.56.01.01 0 01.006.014l-.17.32c-.054-.002-.093.007-.117.028l-.167.14c-.16.141-.28.304-.36.488a1.74 1.74 0 00-.127.383c-.028.164.014.424.195.493.081.435.414.758.85.833.13.023.279.026.408.06.143.039.285.09.426.157a.5.5 0 01-.135.132c-.26.171-.551.245-.87.221a4.027 4.027 0 01-.342-.067l-.055-.003a6.216 6.216 0 01-.377-.136 2.236 2.236 0 01-.315-.178l-.165-.22a.597.597 0 01-.005-.123c0-.006-.005-.015-.016-.027a.007.007 0 00-.012.005c-.002.048-.068.05-.095.022a3.057 3.057 0 01-.288-.339.805.805 0 01-.11-.179 2.547 2.547 0 00-.137-.334 2.14 2.14 0 01.012-1.053.006.006 0 00-.009-.003c-.202.15-.348.342-.44.578a.024.024 0 01-.02.016c-.375.03-.694.184-.903.503a.006.006 0 000 .006.006.006 0 00.005.003c.096-.004.188.004.277.024a.029.029 0 00.025-.006c.274-.23.654-.298.966-.087l-.07.38-.019.112c0 .01-.004.015-.01.016l-.006-.002a.024.024 0 00-.006-.003.016.016 0 00-.013.002.904.904 0 01-.213.122c-.07.022-.19.061-.356.117a.131.131 0 01-.048.006 7.315 7.315 0 00-.261-.009c-.255-.004-.51-.008-.742.061a.54.54 0 00-.161.078c-.234.166-.441.363-.536.625-.044.123-.063.276-.138.407a.013.013 0 000 .012.014.014 0 00.01.008c.004 0 .01-.003.017-.01a.721.721 0 00.063-.08.012.012 0 01.015.002l.06.061a.523.523 0 01-.188.17.054.054 0 01-.032.008.038.038 0 01-.027-.014c-.072-.091.081-.477.125-.582.126-.3.316-.542.571-.725a.3.3 0 01.143-.05.015.015 0 00.01-.006.014.014 0 00.003-.01l-.028-.347a.21.21 0 010-.04c.012-.11.025-.22.04-.327.045-.301.214-.581.422-.837a2.02 2.02 0 01.42-.359.051.051 0 00.02-.036l.028-.25a2.2 2.2 0 01.45-1.081c.287-.38.64-.656 1.057-.83.134-.056.29-.088.47-.097.103-.005.182.02.3.044a.034.034 0 00.03-.008L8.9.862c.064-.055.164-.12.297-.197a2.268 2.268 0 011.77-.229.137.137 0 00.083-.004c.972-.358 2.011-.146 2.726.612a.016.016 0 01.004.013.016.016 0 01-.007.011l-.286.184a.177.177 0 01-.093.028c-.511.01-.924.368-1.09.841-.027.076-.05.184-.07.324a.198.198 0 01-.015.058.022.022 0 01-.007.008.021.021 0 01-.028-.003l-.052-.057a.046.046 0 00-.019-.013c-.26-.09-.472.114-.571.334a.989.989 0 00.008.84c.03.066.091.155.185.265zm-3.97-2.038c.001 0 .003 0 .005-.002a.047.047 0 00.014-.016V1.82c-.001-.001-.003 0-.005.001a.047.047 0 00-.013.017v.001zm-.046.052l.005-.002v-.004l-.002-.001H7.72c0 .001 0 .002-.003.004v.002h.002zm-.026.048c.006.001.009 0 .009-.005l-.001-.003a.004.004 0 00-.005 0c-.001 0-.002 0-.002.002a.21.21 0 000 .006zm1.614.521l-.02-.007a.005.005 0 00-.006.002v.007l.024.005h.003a.004.004 0 00-.001-.007zm-.663.058a.037.037 0 00.014-.015.005.005 0 00-.006-.006.146.146 0 00-.015.017.005.005 0 00.004.005.005.005 0 00.003 0zm-.059.008c.002 0 .005 0 .006-.002a.005.005 0 00.002-.006.005.005 0 00-.005-.002c-.004 0-.005.003-.004.008v.001h.001zm-.475.277l-.01.01a.006.006 0 00.007.01.062.062 0 00.009-.013.005.005 0 000-.006.004.004 0 00-.006 0zm2.653.447c-.002-.002-.004-.003-.006-.002l-.003.001v.004l.001.003.003.002c.003 0 .005 0 .006-.003V3.25zm-3.017.046l.001-.003c0-.003-.002-.003-.005 0a.002.002 0 000 .003h.004zm3.07.136s0-.002-.003-.005a.07.07 0 00-.018-.019l-.006-.002.002.006a.071.071 0 00.018.019c.003.002.005.002.006.001zm.005.046l-.002-.003a.005.005 0 00-.006 0l-.002.003c0 .002 0 .004.002.005h.001c.005 0 .007-.001.007-.005z" fill="#F9FBFC"></path><path d="M8.374.946c-.01.027-.034.033-.07.018a.146.146 0 01.07-.018z" fill="#798B98"></path><path d="M16.142 1.5a.601.601 0 01-.214-.095.438.438 0 00-.168-.074c-.1-.02-.202-.035-.305-.047a.157.157 0 00-.068.008l-.236.079a.012.012 0 00-.007.005.012.012 0 00-.002.008.013.013 0 00.011.011.696.696 0 01.537.331c.02.032.022.065.047.089a.026.026 0 01.007.012l.037.14v.008a.011.011 0 01-.018.005 1.15 1.15 0 00-.651-.292.042.042 0 01-.025-.012c-.005-.004-.009-.004-.012 0-.004.005-.012.008-.024.009a.189.189 0 01-.072-.004.035.035 0 00-.02-.003 5.638 5.638 0 00-.243.047 1.022 1.022 0 00-.627.487 1.532 1.532 0 00-.152.425c-.197-.132-.265-.31-.204-.534a.984.984 0 01.17-.32v-.002a.006.006 0 00-.002-.003l-.003-.002c-.069-.016-.145 0-.23.05a.46.46 0 00-.232.296.672.672 0 00.063.478.788.788 0 00.621.422.57.57 0 00.383-.09c.018-.013.05-.033.093-.058.216-.126.393-.088.53.113a.102.102 0 01-.044.005.027.027 0 01-.014-.007l-.057-.052a.028.028 0 00-.039 0l-.044.045a1.983 1.983 0 01-.105.162c-.376.489-1.122.451-1.597.175a2.823 2.823 0 01-.513-.405.042.042 0 00-.02-.01.11.11 0 00-.077.016c.002-.016 0-.028-.004-.034-.006-.01-.015-.009-.027.003a.091.091 0 00-.025.054c-.031-.014-.06-.006-.088.024a.703.703 0 00-.198.538c.015.266.2.537.404.706l.002.003v.004a.006.006 0 01-.006.003.825.825 0 01-.13-.031 1.548 1.548 0 01-.751-.515.846.846 0 01-.043-.656c.099-.291.432-.48.714-.562a.024.024 0 00.018-.023.829.829 0 01.283-.616c.233-.21.538-.305.84-.213.039.012.077.004.114-.023.11-.083.277-.24.42-.328.398-.24.838-.297 1.32-.167a1.4 1.4 0 01.683.416zm-1.915.019a1.546 1.546 0 00-.217.163h.002c.001 0 .003 0 .004-.002a3.23 3.23 0 01.217-.152 3.287 3.287 0 01.236-.132v-.001a1.54 1.54 0 00-.242.124z" fill="#F9FBFC"></path><path d="M16.142 1.5c.082.07.147.158.197.264a.025.025 0 01-.01.032 1.465 1.465 0 00-.332.302c-.068.083-.145.187-.14.293.001.007.004.014.009.02.03.034.052.072.067.115-.044.138-.1.237-.08.403a.216.216 0 01-.028.112c-.176-.403-.536-.773-1.008-.765a.418.418 0 00-.326.145c-.056.066-.105.153-.187.203a.366.366 0 01-.367.012 1.53 1.53 0 01.152-.424c.135-.24.344-.402.627-.487.014-.004.095-.02.243-.047a.034.034 0 01.02.003c.011.004.035.006.072.003.012 0 .02-.003.024-.008.003-.004.007-.004.012 0 .007.007.015.011.025.012a1.15 1.15 0 01.658.294c.002 0 .005 0 .007-.002a.012.012 0 00.004-.006v-.007l-.037-.14a.026.026 0 00-.007-.012c-.025-.024-.027-.058-.047-.09a.696.696 0 00-.537-.33.013.013 0 01-.011-.011c0-.003 0-.006.002-.009a.012.012 0 01.007-.005l.236-.079a.157.157 0 01.068-.007c.103.012.205.028.306.047a.438.438 0 01.167.074.602.602 0 00.214.094z" fill="#C2D1D3"></path><path d="M19.163 2.943a.468.468 0 01-.196-.042.709.709 0 01-.108-.074l-.045-.023c-.069-.06-.169-.096-.23-.13a.448.448 0 00-.123-.045.125.125 0 01-.022-.007.628.628 0 00-.079-.029 4.958 4.958 0 01-.154-.032.788.788 0 00-.157-.02 2.055 2.055 0 00-.18.002 1.11 1.11 0 00-.58.234.983.983 0 00-.202.25c-.084.137-.147.27-.19.398a.112.112 0 01-.077.078c-.294.1-.596.146-.906.14a1.915 1.915 0 00-.089-.601.217.217 0 00.029-.113c-.021-.165.035-.264.079-.403a1.802 1.802 0 011.331-.792l.001-.002V1.73l-.001-.002c-.211-.125-.41-.111-.648-.074a.036.036 0 01-.036-.018l-.091-.158a.033.033 0 01.02-.048c.355-.093.715-.07 1.06.06a2.35 2.35 0 00.192.068.01.01 0 01-.008.016.296.296 0 00-.264.15l.001.004.003.004a1.989 1.989 0 011.67 1.211z" fill="#F9FBFC"></path><path d="M7.694 1.938v-.005a.004.004 0 01.009 0c0 .005-.003.007-.009.006z" fill="#798B98"></path><path d="M10.382 2.731a.092.092 0 00-.048-.009.03.03 0 00-.02.011l-.223.275a.133.133 0 00-.015.024.318.318 0 01-.04.06.29.29 0 00-.03.05l-.117.24a.095.095 0 00-.006.022.051.051 0 01-.006.018.336.336 0 00-.04.11l-.005.02c-.008.003-.01.013-.008.027l-.003.014a.045.045 0 00-.006.017l-.014.075a.11.11 0 00-.01.032l-.015.127v.018l-.002.012a.044.044 0 00-.006.023.022.022 0 00-.002.022l.004.206c.006.006.007.016.006.03l.005.016c0 .008 0 .014.005.02a.14.14 0 00.002.075c0 .006 0 .012.002.017.003.022.01.04.02.054l.002.022c0 .008.001.017.005.025 0 .009.002.018.007.028-.003.016 0 .028.01.036 0 .027.008.05.022.07a.031.031 0 00.002.023c0 .012.005.025.012.036l.002.005.07.148a.051.051 0 00.02.032.005.005 0 01.003.005l-.001.002-.002.002-.008.005a.01.01 0 01-.006 0 .01.01 0 01-.005-.001l-.046-.037a.025.025 0 00-.028-.003l-.42.243a.016.016 0 01-.01.002.016.016 0 01-.01-.005 1.785 1.785 0 01-.3-.47c-.071-.16-.088-.36-.108-.547a.652.652 0 01.01-.233.022.022 0 00-.005-.009l-.045-.048a1.15 1.15 0 01.38-.183.02.02 0 00.013-.016c.1-.643.69-1.192 1.332-1.272h.004c.002 0 .003.002.004.003a.009.009 0 01.002.004.01.01 0 010 .004.106.106 0 01-.02.034c-.12.152-.225.315-.314.49z" fill="#F9FBFC"></path><path d="M9.306 2.466a.066.066 0 01-.023-.005.005.005 0 01-.001-.006s.001-.002.003-.002h.003l.02.007.002.001v.003a.004.004 0 01-.004.002zM8.64 2.51a.147.147 0 01.013-.013.005.005 0 01.006.006.037.037 0 01-.015.016h-.002a.005.005 0 01-.004-.006.005.005 0 01.002-.003zM8.585 2.524c-.001-.005 0-.008.004-.009a.005.005 0 01.005.003v.003s0 .002-.002.002a.008.008 0 01-.006.002l-.001-.001z" fill="#798B98"></path><path d="M18.814 2.804c.007.018.022.025.045.022.052.041.088.066.108.075a.468.468 0 00.196.042l.05.156a.013.013 0 01-.02.014c-.126-.081-.25-.158-.372-.23-.578-.342-1.426-.398-1.741.339-.09.208-.08.414-.05.647v.004a.011.011 0 01-.002.004.01.01 0 01-.003.003.01.01 0 01-.004 0c-.398.011-.705.1-.96.422l-.075-.143a.655.655 0 00-.11-.196l.038-.321c.31.006.612-.04.906-.14a.112.112 0 00.077-.077c.043-.129.106-.262.19-.4a.987.987 0 01.203-.249c.077-.063.17-.116.28-.16a1.11 1.11 0 01.3-.074c.025-.003.085-.003.18-.002.047.001.099.008.156.02l.154.033c.01.001.036.01.079.028a.122.122 0 00.022.007c.047.01.087.025.123.045.061.035.162.071.23.13z" fill="#C2D1D3"></path><path d="M4.93 4.8a4.56 4.56 0 00-.364.517c-.03.05-.082.192.014.198l-.067.095a.008.008 0 01-.014-.003c-.056-.498.007-.98.188-1.449.114-.296.258-.557.43-.783.23-.302.51-.541.842-.718a.019.019 0 01.026.023 1.79 1.79 0 00-.12.705.037.037 0 01-.019.033 1.431 1.431 0 00-.356.267c-.3.315-.487.686-.56 1.116z" fill="#F9FBFC"></path><path d="M10.382 2.731c-.175.362-.24.745-.193 1.148.024.206.093.4.207.583a1.83 1.83 0 00.975.776l.002.004-.001.004a.007.007 0 01-.003.003c-.115.054-.225.126-.355.174-.274.1-.557.137-.85.11-.572-.053-1.132-.403-1.279-.982a1.755 1.755 0 01-.019-.754.052.052 0 01.008-.019.36.36 0 01.107-.11l.045.048a.022.022 0 01.005.02.652.652 0 00-.01.222c.02.187.037.387.108.548.077.175.177.331.3.47a.016.016 0 00.02.002l.42-.243a.025.025 0 01.028.003l.046.037a.01.01 0 00.005.002.01.01 0 00.006-.001l.008-.005.002-.002v-.002a.005.005 0 00-.001-.005.051.051 0 01-.02-.032l-.071-.148-.002-.005c.003-.018 0-.03-.012-.036a.031.031 0 01-.002-.023l-.021-.07c-.01-.008-.014-.02-.011-.036l-.007-.028a.054.054 0 01-.005-.025l-.001-.022a.104.104 0 01-.02-.054l-.003-.017a.14.14 0 01-.002-.076.041.041 0 00-.005-.019l-.005-.017c.003-.02.001-.029-.006-.029l-.004-.206.002-.022a.061.061 0 00.007-.019l.001-.016v-.018l.015-.127c.008-.012.011-.023.01-.032l.014-.075a.05.05 0 00.006-.013.03.03 0 00.003-.018c-.002-.015 0-.024.008-.028a.025.025 0 00.004-.018.336.336 0 01.04-.111.05.05 0 00.007-.018.095.095 0 01.006-.022l.117-.24a.29.29 0 01.03-.05c.017-.021.03-.04.04-.06a.133.133 0 01.015-.024l.224-.275a.03.03 0 01.019-.01c.014-.003.03 0 .048.008z" fill="#C2D1D3"></path><path d="M8.117 2.81a.062.062 0 01-.009.013.006.006 0 01-.007-.002.006.006 0 01-.001-.003l.001-.004a.235.235 0 01.01-.01.004.004 0 01.005 0 .005.005 0 010 .006zM18.858 2.826c-.023.003-.037-.004-.044-.022l.044.022z" fill="#798B98"></path><path d="M15.126 2.987a.42.42 0 01.017.396.738.738 0 01-.259.31 1.105 1.105 0 01-.252.134c-.421.155-.825.157-1.21.005a1.338 1.338 0 01-.78-.793.534.534 0 01-.026-.124.11.11 0 01.078-.016.042.042 0 01.02.01c.188.182.36.317.512.406.475.276 1.221.314 1.597-.175a1.974 1.974 0 00.105-.162l.044-.045a.028.028 0 01.038 0l.058.052a.027.027 0 00.014.006c.013.002.028 0 .044-.004zM12.56 2.939c-.046.537.166 1.015.656 1.26a.024.024 0 01.012.016.023.023 0 01-.003.019.587.587 0 01-.253.21.857.857 0 01-.885-.07c.034.043.074.089.12.136a1.242 1.242 0 00.955.403v.001l-.002.002c-.101.055-.209.094-.322.117-.332.066-.651.06-.957-.021a1.74 1.74 0 01-1.146-1.016l.368-.04a.025.025 0 01.02.006c.045.043.1.088.164.137.033.025.061.027.089.054a1.17 1.17 0 00.416.148.037.037 0 00.039-.023.035.035 0 00.002-.016l-.011-.143-.002-.008-.083-.234.056-.207c.2.248.45.42.75.516a.827.827 0 00.134.03.005.005 0 00.003-.002V4.21l-.002-.003c-.204-.169-.39-.44-.404-.706a.702.702 0 01.198-.538c.028-.03.057-.038.088-.024zM10.765 3.255c-.001.003-.003.004-.006.003a.007.007 0 01-.003-.002.007.007 0 01-.002-.003l.001-.004.003-.001c.002 0 .004 0 .006.002l.002.003-.001.002zM7.747 3.296a.002.002 0 01-.003 0 .002.002 0 010-.003c.002-.003.003-.003.004 0l-.001.003z" fill="#C2D1D3"></path><path d="M19.744 4.571c-.037-.012-.058-.04-.062-.086a.065.065 0 00-.016-.038l-.156-.174a.012.012 0 00-.007-.004c-.006-.001-.013-.006-.021-.014-.257-.26-.546-.382-.903-.221a.024.024 0 00-.006.003l-.088.066a.048.048 0 00-.01.012c-.045.065-.082.116-.112.194a7.043 7.043 0 01-.156.39.837.837 0 01-.215.255.843.843 0 01-.3.144c-.33.094-.636.046-.92-.143-.18-.12-.282-.304-.306-.552l.093-.071a.013.013 0 01.01-.002.012.012 0 01.008.005.68.68 0 00.525.35c.207.026.408-.004.604-.096a.02.02 0 00.01-.024c-.084-.227-.132-.45-.042-.696.136-.373.519-.57.9-.536.352.032.663.281.87.579.145.21.245.43.3.659z" fill="#F9FBFC"></path><path d="M10.8 3.422c.008.007.015.012.016.01.002-.001-.003-.008-.01-.015-.008-.007-.015-.012-.016-.01-.002.001.003.008.01.015z" fill="#798B98"></path><path d="M8.923 3.41l-.064.29c-.012.055.014.105-.039.151a3.41 3.41 0 00-.238.237c-.206.224-.265.554-.235.853-.18-.069-.223-.329-.195-.493a1.74 1.74 0 01.126-.383c.081-.184.201-.347.361-.489l.167-.14c.025-.02.063-.03.117-.027z" fill="#C2D1D3"></path><path d="M10.822 3.478c0 .003-.002.005-.007.005-.003-.001-.003-.003-.003-.006l.002-.002a.005.005 0 01.006 0l.002.003zM9.824 3.58a.03.03 0 01-.003.017v-.004l.003-.014z" fill="#798B98"></path><path d="M7.109 4.765l-.087-.019c-.312-.211-.692-.143-.966.086a.029.029 0 01-.025.007 1.065 1.065 0 00-.28-.025.006.006 0 01-.003-.002v-.006c.21-.32.53-.473.903-.504a.024.024 0 00.02-.015 1.286 1.286 0 01.444-.579.006.006 0 01.005.004v.003a2.14 2.14 0 00-.011 1.05z" fill="#081A2B"></path><path d="M9.777 3.862l-.002.016v-.004l.001-.012zM16.062 4.303a2.154 2.154 0 00-.127.277.978.978 0 00-.003.51.006.006 0 01-.003.003.006.006 0 01-.003.001l-.004-.001a.695.695 0 01-.267-.455.713.713 0 01.037-.263c.043-.144.105-.282.185-.412a.64.64 0 01.027.084.322.322 0 00.082.113l.076.143z" fill="#798B98"></path><path d="M19.744 4.57c.053.234.06.47.019.709a.061.061 0 00.005.036c.029.061.078.153.148.275.172.298.2.623.083.976a1.692 1.692 0 00-.333-.824.08.08 0 01-.013-.075.791.791 0 00.038-.373c-.096-.425-.337-.872-.763-1.007a.276.276 0 00-.123-.014.076.076 0 00-.064.068c-.016.181-.03.347-.079.494a1.227 1.227 0 01-.38.567c-.317.266-.693.364-1.129.294a1.178 1.178 0 01-.786-.477.724.724 0 01-.129-.311c-.024-.2.052-.368.228-.505.024.248.126.432.306.552.284.19.59.237.92.143a.845.845 0 00.3-.144.835.835 0 00.215-.254c.015-.029.067-.159.156-.391.03-.078.067-.13.111-.194a.045.045 0 01.011-.012l.088-.066a.026.026 0 01.006-.004c.357-.16.646-.039.902.222.009.008.016.013.022.014.003 0 .006.002.007.004l.156.173c.01.011.015.025.016.039.004.045.025.074.062.086z" fill="#C2D1D3"></path><path d="M9.786 4.19a.025.025 0 01-.005-.02.041.041 0 01.005.02zM15.648 5.033c-.15.048-.308.063-.486.081l-.045-.04a1.674 1.674 0 00.243-.53.007.007 0 01.004-.002l.004.001.002.003c.068.176.16.339.278.487z" fill="#798B98"></path><path d="M7.109 4.765c.053.107.1.219.137.334a.805.805 0 00.11.18c.091.123.187.236.288.338.027.028.093.026.095-.022a.007.007 0 01.012-.005c.01.011.016.02.016.027a.599.599 0 00.005.122l-.015-.002a.01.01 0 00-.01.015c.075.135.165.257.27.366a.106.106 0 00.027.02l.201.107c.15.079.297.203.421.287.016.01.034.019.053.024.14.04.273.101.4.186a2.93 2.93 0 01-.882-.043 1.462 1.462 0 01-.851-.52c-.246-.3-.391-.652-.434-1.053l.07-.38.087.019zM4.93 4.8c-.004.067-.013.172-.025.315a.123.123 0 01-.039.084c-.105.096-.2.201-.286.315-.096-.006-.044-.147-.014-.198.106-.176.227-.348.363-.516zM15.87 6.39a1.133 1.133 0 01.03-.333.074.074 0 000-.034.358.358 0 00-.108-.19 6.349 6.349 0 01-.156-.145c-.02-.019-.06-.042-.069-.056a10.02 10.02 0 00-.185-.187c-.025-.025-.049-.063-.076-.096a.613.613 0 01-.054-.075c-.03-.05-.06-.104-.09-.16.178-.018.337-.033.486-.08.137.157.241.26.313.31.254.175.458.296.616.495.082.103.11.212.083.328a.387.387 0 01-.3.274.829.829 0 01-.49-.051z" fill="#C2D1D3"></path><path d="M15.117 5.074l.045.04c.03.056.06.11.09.16a.602.602 0 00.054.075c.027.034.05.071.076.096.122.122.184.184.185.187.008.014.05.038.07.057.043.042.095.09.155.145.054.05.09.113.108.19a.072.072 0 010 .034c-.027.108-.037.22-.03.332l-.199-.09a.007.007 0 00-.01.003c-.001.002-.002.004-.001.006l.003.004c.107.094.226.18.355.26a.172.172 0 00-.046.038.016.016 0 000 .019.54.54 0 00.08.086c.038.034.065.06.081.08a1.52 1.52 0 01.181.3c.083.14.142.283.18.43a.059.059 0 010 .02c-.002.023.013.034.016.065a.798.798 0 01-.222.673c-.07.074-.146.153-.234.226a.522.522 0 00-.11.127.013.013 0 01-.007.005.014.014 0 01-.009 0 .013.013 0 01-.008-.014c.01-.087.022-.184.033-.29a.668.668 0 00-.007-.251.665.665 0 00-.092-.205 9.836 9.836 0 01-.156-.208l-.119-.298a.054.054 0 00-.014-.02c-.18-.158-.261-.34-.44-.444a55.63 55.63 0 01-.283-.168 2.236 2.236 0 01-.187-.133 2.162 2.162 0 00-.25-.131.042.042 0 00-.031-.003.155.155 0 01-.121-.011c-.025-.013-.053-.013-.075-.027a.76.76 0 00-.195-.093l-.187-.1a.143.143 0 01-.044-.039l-.144-.18a.045.045 0 00-.016-.013c-.087-.043-.198-.048-.297-.057a.01.01 0 00-.01.007.01.01 0 00.002.006 5.74 5.74 0 00.171.06c.113.037.188.16.238.262a.034.034 0 00.014.014.316.316 0 00.068.032c.111.029.21.064.294.104.093.044.21.105.352.184.006.003.01.007.014.012a.115.115 0 00.008.01.09.09 0 00.057.03c.026.003.044.014.054.032a.022.022 0 00.017.012c.01.001.017.003.02.005.156.092.284.19.386.293.13.132.232.235.306.307.076.075.127.131.154.168.106.148.19.251.25.41.024.065.041.146.052.243.023.214.038.412.043.594.005.172-.026.41-.03.563-.015.548-.024.868-.028.963-.006.2-.017.468-.034.805-.014.29-.024.558-.031.805a.582.582 0 01-.012.131.023.023 0 000 .017c.008.02.006.034-.004.046a.017.017 0 00-.002.02c.011.016.011.033 0 .05a.018.018 0 000 .02.025.025 0 01.002.022.074.074 0 00-.005.028c.001.015 0 .089-.005.22-.002.04-.02.086-.008.12a.04.04 0 01-.002.029l-.012.07c-.044.27-.201.401-.472.394a.379.379 0 01-.122-.016.162.162 0 00-.057-.018.086.086 0 01-.023-.002 10.357 10.357 0 00-.47-.124.569.569 0 00-.238-.027 1.658 1.658 0 01-.299.049c-.008 0-.025 0-.053-.003a.44.44 0 01-.34-.21.01.01 0 00-.005 0 .01.01 0 00-.01.007c-.094.277-.037.511.17.703.005.005.014.008.026.009a.014.014 0 00-.001.008c0 .003.001.005.003.007.078.08.16.127.286.157.146.035.277.09.355.226.017.03.06.101.13.213.01.013.02.024.035.032a.645.645 0 01.174.146 7.516 7.516 0 01-.209-.08 2.35 2.35 0 00-.36-.113 1.04 1.04 0 00-.614.058c-.169.066-.35.13-.524.162a.366.366 0 01-.212-.032v-.336c0-.004-.002-.007-.003-.01a.027.027 0 00-.006-.01c-.397-.363-.706-.645-.992-1.003a.032.032 0 01-.007-.018.017.017 0 00-.01-.015c-.032-.015-.046-.067-.064-.09a3.33 3.33 0 01-.153-.225.045.045 0 01-.007-.02c-.001-.014-.021-.028-.032-.043a1.285 1.285 0 00-.417-.398c-.108-.063-.291-.13-.404-.21a1.348 1.348 0 01-.285-.283.943.943 0 01-.095-.134c-.013-.023-.04-.043-.052-.064a.026.026 0 010-.027c.075-.127.036-.272-.038-.395a4.051 4.051 0 00-.33-.464l-.094-.073a.112.112 0 01-.038-.025 11.407 11.407 0 01-.122-.179 1.352 1.352 0 00-.298-.288 1.732 1.732 0 00-.132-.098 1.604 1.604 0 01-.13-.1 4.677 4.677 0 00-.233-.186l-.38-.3a.014.014 0 00-.022.007l-.003.01a.033.033 0 00.015.038c.117.07.202.125.255.166.1.076.116.166.165.271.031.067.06.136.1.174.073.07.107.073.213.106.073.022.14.08.198.14.106.114.168.18.183.198a.095.095 0 00.02.018c.095.062.187.116.168.245a.042.042 0 01-.016.027.1.1 0 00-.036.047.636.636 0 01.08.23c.008.074-.006.18.01.262a.61.61 0 00.166.316.462.462 0 01.077.175l-.041.068a.144.144 0 01-.018.024c-.067.07-.1.148-.06.248a.069.069 0 01.004.019l.018.193a.009.009 0 00.008.008l.005-.001a.009.009 0 00.004-.004.254.254 0 00.028-.096.051.051 0 01.023-.041c.174-.111.345-.118.511-.02.088.05.21.147.367.287.245.22.426.473.545.761.006.014.008.03.005.045a.998.998 0 01-.072.248l-.114.25a.207.207 0 00-.014.042c-.031.15-.033.373-.083.534-.04.13-.103.257-.188.382-.062.092-.166.172-.243.247a.347.347 0 00-.108.18 2.625 2.625 0 00-.01.173c-.008.168.064.252.235.276a.025.025 0 01.017.01.026.026 0 01.004.01v.011l-.117.413a1.816 1.816 0 01-.033.423.044.044 0 01-.026.031.042.042 0 01-.04-.005l-.242-.172a.018.018 0 00-.008-.003.032.032 0 01-.023-.008.158.158 0 00-.032-.028 2.73 2.73 0 01-.213-.129 4.595 4.595 0 00-.212-.128 18.663 18.663 0 01-.73-.434 3.707 3.707 0 01-.085-.06.444.444 0 00-.171-.072c.004 0 .005-.008 0-.024a.82.82 0 01.175-.336.097.097 0 00.015-.024l.137-.298a2.624 2.624 0 00.208-.232c.072-.09.168-.162.265-.25.02-.02.081-.11.061-.15-.006-.015-.007-.026 0-.033.005-.008.005-.019 0-.031-.008-.016-.009-.029-.002-.04a.01.01 0 00.001-.004l-.004-.1a.023.023 0 01.007-.017l.127-.122a.019.019 0 00.004-.02.017.017 0 00-.003-.006l-.001-.001a.015.015 0 00-.012-.005.015.015 0 00-.011.005l-.133.144a.03.03 0 00-.008.022l.015.239c0 .004 0 .009-.002.013a.293.293 0 01-.094.12 14.65 14.65 0 00-.305.24.927.927 0 00-.215.236 2.781 2.781 0 00-.272.58.024.024 0 01-.03.005 12.054 12.054 0 01-1.145-.775.113.113 0 01-.02-.019.65.65 0 00-.245-.18 2.753 2.753 0 01-.144-.441 10.283 10.283 0 01-.219-1.106.008.008 0 00-.004-.003c-.004-.001-.006 0-.004.003l-.038-.338a.016.016 0 00-.01-.013.016.016 0 00-.01 0 .015.015 0 00-.007.004.376.376 0 01-.085.066.705.705 0 01-.274.1 1.26 1.26 0 01-.78-.152.059.059 0 01-.014-.012c-.037-.039-.085-.054-.126-.09a2.343 2.343 0 01-.456-.532 1.392 1.392 0 01-.126-.256 1.704 1.704 0 01-.083-.274 20.451 20.451 0 01-.117-.708 1.352 1.352 0 01-.028-.296.449.449 0 000-.103.072.072 0 00.01-.028c.007-.029.022-.038.046-.028l.002.01c-.002.043.018.09.024.12.074.401.13.724.277 1.07a1.704 1.704 0 00.229.393h.001l.141.132a.024.024 0 00.015.006l.013.001h.004a.007.007 0 00.003-.008l-.001-.003a1.853 1.853 0 01-.209-.272 13.739 13.739 0 00-.213-.372l.001-.006.004-.004a2.046 2.046 0 01.593-.007.41.41 0 00.15.186c.179.089.367.175.566.257.201.083.382.037.424-.205l.16.086a.03.03 0 00.013.004c.01 0 .022.003.035.008a.516.516 0 00.264.035c.024-.003.044.01.064-.002.027-.015.047-.022.062-.02.006 0 .011 0 .016-.003a.828.828 0 00.198-.135.785.785 0 00.21-.612c.266-.306.319-.745.166-1.115a3.85 3.85 0 00-.08-.184.025.025 0 01-.001-.018.024.024 0 01.01-.014l.327-.191a1.437 1.437 0 00.375-.573c.071-.206.112-.324.123-.352a1.33 1.33 0 01.524-.666c.106-.07.271-.148.362-.19.133-.063.289-.18.413-.262a.173.173 0 00.034-.029l.383-.43c.077-.086.163-.101.283-.097.188.007.336.01.444.005a2.5 2.5 0 001.256-.382c.126-.078.242-.151.348-.22.14-.09.33-.073.486-.073.658 0 1.255-.315 1.648-.84zm-5.175 2.46c.018-.035.024-.059.015-.07a5.6 5.6 0 00-.038-.057.03.03 0 00-.052.008l-.05.133a.018.018 0 00-.002.007l-.005.128a.046.046 0 00.015.036l.003.002a.02.02 0 00.034-.008c.02-.059.047-.119.08-.18zM9.587 8.88a2.905 2.905 0 00.38.103c.297.04.592.094.884.166a.78.78 0 00.13.016.864.864 0 00.213.143l.127.038c.206.066.4.114.584.146.285.048.536.046.803-.02a.44.44 0 00.09-.032.033.033 0 00.022-.006c.004-.005.008-.007.01-.006.003.001.005.003.006.005a.014.014 0 01.003.007v.007a.443.443 0 01-.157.093 1.61 1.61 0 01-.886.02.015.015 0 00-.019.01l-.103.367a.023.023 0 000 .01c0 .002 0 .005.002.008a.023.023 0 00.014.01c.204.055.415.08.634.076a2.941 2.941 0 00.49-.075c.07-.019.15-.05.244-.097a.295.295 0 00.177.106c.311.058.709-.13.956-.32.251-.194.467-.415.706-.64-.013.1-.013.192-.003.273.003.026-.01.041-.002.063a.158.158 0 01.007.044c.009.24-.02.467-.087.681-.09.294-.216.635-.376 1.023-.045.108-.105.205-.158.306a.066.066 0 00-.006.02c-.009.044-.04.077-.057.128v.003l.002.003.003.002.004-.001c.004-.002.009-.014.015-.035a.103.103 0 01.02-.04c.037-.04.052-.106.086-.155a3.034 3.034 0 00.419-.785 15.835 15.835 0 00.218-.693l.032-.053a.08.08 0 01.015-.018.353.353 0 00.112-.227c0-.007 0-.014-.002-.02a.395.395 0 01-.022-.13c0-.155-.004-.32-.014-.495a.123.123 0 01.03-.088l.163-.184a.04.04 0 01.004-.003l.251-.2a.15.15 0 01.03-.018.512.512 0 00.14-.101c.01-.01.015-.02.013-.03a.012.012 0 00-.02-.006l-.051.05a1.457 1.457 0 00-.464.377.48.48 0 01-.069.065h-.007a.014.014 0 01-.009-.012 1.136 1.136 0 00-.214-.59.736.736 0 00-.099-.104 3.355 3.355 0 00-.13-.11l-.227-.12a.012.012 0 00-.005-.002.135.135 0 01-.069-.025 3.711 3.711 0 00-.277-.09 7.545 7.545 0 00-1.504-.186 13.551 13.551 0 00-.554 0c-.025 0-.05-.009-.069.002a.018.018 0 01-.006.001l-.578.046-.005.002a.206.206 0 01-.052.014 6.7 6.7 0 00-.734.162c-.167.046-.317.1-.451.163-.23.106-.375.176-.435.207-.25.136-.518.308-.801.519a.02.02 0 00-.008.018.019.019 0 00.012.014l.14.052h.003c.025-.004.05.02.074.03.15.054.304.093.462.118zm-.432 2.308c.002.006.005.01.006.01a.006.006 0 00.006 0 .006.006 0 00.003-.005.076.076 0 00-.008-.012h-.006a.005.005 0 00-.002.003v.004zm.074.085a.068.068 0 00-.015-.022l-.002-.002h-.003l-.004.002a.006.006 0 00.001.008l.017.018.002.001h.003l.001-.003v-.002zm.028.03c0-.002-.003-.005-.006-.008a.006.006 0 00-.008 0 .005.005 0 000 .008.019.019 0 00.01.005h.001l.002-.001v-.004zm.04.063l.001.002.002.001.001.001h.001L9.3 11.37l-.002-.002-.001-.001h-.002zm4.608.838l-.025.016-.002.002v.003l.003.002h.003a.052.052 0 00.026-.018v-.004l-.003-.001h-.002zm-.33.298l.012-.018v-.004a.005.005 0 00-.003-.002h-.003a.005.005 0 00-.003.001.041.041 0 00-.01.02v.003l.002.002h.003l.002-.002zm-.014.04c-.004.002-.006.005-.006.01l.002.001h.002l.005-.008v-.003h-.004zm-3.789.14c-.002 0-.006.002-.01.006a.005.005 0 00-.001.006l.002.002h.003a.03.03 0 00.01-.002.006.006 0 00.002-.003.006.006 0 00-.002-.007.005.005 0 00-.004-.001z" fill="#F9FBFC"></path><path d="M6.934 5.238a1.536 1.536 0 00.137.627.012.012 0 01-.014.01c-.2-.05-.365-.087-.495-.11a1.78 1.78 0 00-1.467.355c-.169.132-.326.32-.487.53l-.06-.06a.013.013 0 00-.015-.002.723.723 0 01-.064.079c-.006.008-.012.011-.016.01a.014.014 0 01-.01-.007.013.013 0 010-.012c.075-.131.094-.285.138-.407.095-.262.302-.459.536-.625a.54.54 0 01.16-.078c.233-.07.488-.065.743-.06.091 0 .178.004.26.008a.131.131 0 00.049-.006l.356-.118a.903.903 0 00.22-.124h.006l.006.004a.011.011 0 00.006.002c.006 0 .01-.006.01-.016z" fill="#C2D1D3"></path><path d="M19.69 5.294a.791.791 0 01-.037.373.08.08 0 00.013.075c.176.224.287.499.333.824a.505.505 0 01-.186.32c-.168.134-.279.023-.33-.141a.07.07 0 01-.004-.024c.004-.179-.005-.297.013-.445l.048-.458c.02-.188-.109-.373-.263-.467a.011.011 0 01-.005-.012.01.01 0 01.003-.005.01.01 0 01.007-.003l.409-.037zM19.03 5.52c0-.002.001-.004.003-.005a.007.007 0 01.01.006c.021.155.013.305-.023.45-.1.398-.495.518-.862.488a.01.01 0 01-.005-.002.01.01 0 01-.003-.004.01.01 0 01-.001-.004v-.005a.867.867 0 01.304-.348c.15-.11.24-.177.271-.204.077-.065.159-.149.245-.252a.31.31 0 00.06-.12zM7.772 5.74l.165.22a.218.218 0 00.112.118.006.006 0 010 .006.034.034 0 00-.004.02c0 .006.006.011.015.014.09.025.197.095.305.144a.12.12 0 01.025.016c.13.108.21.169.238.184a3.642 3.642 0 00.383.153c.007.001.021.012.044.034a.024.024 0 00.006.004l.157.08a.239.239 0 00-.098.008 1.45 1.45 0 00-.401-.185.184.184 0 01-.053-.024c-.124-.084-.271-.208-.42-.287l-.202-.107a.106.106 0 01-.027-.02 1.76 1.76 0 01-.272-.372.01.01 0 01.012-.01l.015.003z" fill="#798B98"></path><path d="M16.018 6.572c.149.071.328.138.537.2.13.04.265.101.404.186.363.223.584.575.607 1.004.015.282-.096.53-.405.567a3.353 3.353 0 01-.219.011c-.248.008-.48.056-.634.27-.116.16-.14.342-.148.553-.025.62-.066 1.742-.124 3.366-.007.199-.03.308-.13.457-.176.262-.5.248-.763.153a7.472 7.472 0 01-.414-.16 1.29 1.29 0 00-.338-.113c-.27-.023-.543.099-.67.346-.012 0-.02-.004-.026-.008-.207-.192-.264-.427-.17-.703l.004-.005a.01.01 0 01.006-.002.011.011 0 01.01.005.44.44 0 00.388.208 1.66 1.66 0 00.3-.049.569.569 0 01.236.026c.263.066.42.107.471.124a.086.086 0 00.023.003.16.16 0 01.057.017c.02.01.06.015.122.016.27.008.428-.123.472-.393l.012-.07a.04.04 0 00.002-.029c-.012-.035.006-.08.008-.12a5.78 5.78 0 00.005-.22c0-.009.001-.018.005-.028a.025.025 0 00-.002-.022.018.018 0 010-.02.044.044 0 000-.05.017.017 0 01.002-.02c.01-.012.012-.027.004-.046a.023.023 0 010-.017.582.582 0 00.012-.131c.007-.248.017-.516.031-.806.017-.336.028-.604.034-.805.004-.094.013-.415.028-.962.004-.153.035-.391.03-.563a7.292 7.292 0 00-.043-.594 1.019 1.019 0 00-.052-.242c-.06-.16-.144-.263-.25-.411a1.586 1.586 0 00-.154-.168 39.063 39.063 0 01-.306-.308c-.102-.103-.23-.2-.386-.292a.062.062 0 00-.02-.005.022.022 0 01-.017-.012c-.01-.019-.028-.03-.054-.032a.09.09 0 01-.057-.03.115.115 0 01-.008-.01.042.042 0 00-.014-.013 6.925 6.925 0 00-.352-.183 1.625 1.625 0 00-.294-.104.319.319 0 01-.068-.032.033.033 0 01-.014-.015c-.05-.102-.125-.225-.238-.26a5.708 5.708 0 01-.171-.061.01.01 0 01-.001-.006.01.01 0 01.01-.007c.098.008.209.014.296.056a.045.045 0 01.016.014l.143.18a.143.143 0 00.046.038l.186.1.005.003a.76.76 0 01.19.09c.022.015.05.015.075.028.04.02.08.024.121.01a.042.042 0 01.03.003c.142.068.226.112.251.132.087.066.149.11.187.133l.284.168c.178.103.26.285.44.444a.054.054 0 01.013.02l.118.298.003.005.154.203a.665.665 0 01.092.204c.017.056.02.14.007.252-.011.106-.023.203-.033.29a.013.013 0 00.017.014.013.013 0 00.008-.005.522.522 0 01.11-.128c.087-.072.162-.152.233-.225a.798.798 0 00.222-.674c-.004-.03-.019-.041-.015-.064 0-.007 0-.014-.002-.021a1.644 1.644 0 00-.191-.454 1.52 1.52 0 00-.169-.275.771.771 0 00-.081-.08.54.54 0 01-.08-.087.016.016 0 010-.02.17.17 0 01.046-.037zm-.183 2.357a.004.004 0 00-.002-.003h-.003s-.002 0-.003.002l-.002.003c0 .002 0 .005.003.008l.002.002h.003l.002-.001.001-.003V8.93zM10.031 5.99l.44.05c.002 0 .004 0 .006.002a.015.015 0 01.005.006v.007a1.729 1.729 0 01-1.265.679l-.156-.081a.024.024 0 01-.006-.004c-.022-.022-.037-.033-.044-.034a3.639 3.639 0 01-.383-.154 2.358 2.358 0 01-.238-.183.12.12 0 00-.025-.016c-.108-.05-.214-.12-.305-.144-.01-.003-.014-.008-.015-.014 0-.007.001-.014.005-.02a.006.006 0 000-.007l-.002-.001a.218.218 0 01-.111-.117c.124.082.23.141.316.179a6.204 6.204 0 00.376.136l.055.003a4.032 4.032 0 00.341.067c.32.023.61-.05.871-.222a.5.5 0 00.135-.132z" fill="#C2D1D3"></path><path d="M8.177 7.145a.873.873 0 01-.113.096.414.414 0 00-.062.05.697.697 0 01-.058.057.677.677 0 00-.082.089c-.072.09-.131.169-.179.236-.033.047-.08.091-.13.145a.57.57 0 01-.112.094 1.525 1.525 0 01-.308.153.119.119 0 01-.058.009.02.02 0 00-.017.004.201.201 0 00-.004.003.054.054 0 01-.023.01l-.204.025a.071.071 0 01-.024 0 .597.597 0 00-.082-.01.609.609 0 01-.093-.012 1.386 1.386 0 01-.466-.183.017.017 0 00-.022.005l-.165.23a.017.017 0 01-.027 0c-.236-.305-.521-.517-.924-.502-.366.014-.646.182-.84.506-.019.033-.035.073-.055.107a.036.036 0 01-.02.016 2.242 2.242 0 00-.597.314c-.08.058-.156.125-.227.199-.154-.755.038-1.548.597-2.073a.713.713 0 01.176-.125.01.01 0 01.009.014.555.555 0 00-.012.26c.032.16.185.238.337.226.144-.012.294-.132.385-.243.135-.164.227-.273.276-.326.35-.378.965-.585 1.445-.366.16.073.296.193.407.357a.66.66 0 01.105.471c-.043.286-.35.46-.554.183a.007.007 0 00-.008-.003.008.008 0 00-.006.007c0 .069.017.13.052.183a.49.49 0 00.541.22c.158-.032.288-.131.422-.233a.97.97 0 01.72-.193z" fill="#F9FBFC"></path><path d="M3.605 9a.808.808 0 00-.004.44c.013.049.031.105.055.169.021.057.078.157.172.3.015.022.028.057.04.064.033.023.038.047.059.085a.026.026 0 00.006.008l.218.187a.013.013 0 01.003.005.013.013 0 01-.004.016h-.015a1.061 1.061 0 01-.215-.173 2.5 2.5 0 01-.634-1.315c.07-.075.146-.141.226-.2.183-.134.383-.239.598-.313a.035.035 0 00.019-.016c.02-.034.036-.075.055-.107.194-.324.474-.493.84-.506.403-.015.688.197.924.503a.017.017 0 00.021.004.017.017 0 00.006-.005l.165-.23a.017.017 0 01.022-.005c.141.088.297.15.466.183.033.006.064.01.093.012a.597.597 0 01.082.009.071.071 0 00.024 0l.204-.025a.055.055 0 00.023-.009l.004-.003a.021.021 0 01.017-.005c.014.003.034 0 .058-.009.102-.036.204-.086.308-.152a.569.569 0 00.112-.094c.05-.054.097-.098.13-.145a5.79 5.79 0 01.179-.237.677.677 0 01.082-.088.698.698 0 00.058-.057.413.413 0 01.062-.05.873.873 0 00.113-.096c.1-.002.195.007.284.026a90.404 90.404 0 01.387.087.007.007 0 010 .008.915.915 0 00-.507.346c-.095.13-.173.345-.247.475-.216.377-.577.614-1.008.633-.297.013-.55-.046-.78-.224a2.955 2.955 0 01-.234-.198c-.101-.097-.18-.142-.3-.228-.44-.315-1.072-.275-1.438.136a.493.493 0 00.042.725c.032.029.07.06.114.093a.064.064 0 01.025.063.753.753 0 01-.152.332c-.103.13-.303.096-.418-.004a.927.927 0 01-.309-.583.008.008 0 00-.012.005L3.604 9zM9.942 7.533c-.033.061-.06.121-.08.18a.021.021 0 01-.015.014.02.02 0 01-.02-.006l-.002-.002a.046.046 0 01-.015-.036l.005-.129.001-.006.05-.133a.03.03 0 01.053-.008l.038.056c.009.012.003.036-.015.07zM14.897 9.017a.81.81 0 00-.117-.495c-.306-.542-.934-.647-1.501-.696-.293-.026-.813-.07-1.003.188-.034.045-.051.108-.07.161a.022.022 0 01-.018.015 4.21 4.21 0 00-1.03.283l-.58.24a2.21 2.21 0 01-.991.168 2.499 2.499 0 01-.462-.118c-.025-.01-.05-.035-.074-.03h-.004l-.139-.052a.018.018 0 01-.012-.015.019.019 0 01.008-.018c.283-.21.55-.382.802-.518.059-.032.203-.1.434-.208.134-.062.284-.116.451-.162a6.7 6.7 0 01.735-.162.204.204 0 00.05-.014.02.02 0 01.006-.002l.578-.046c.002 0 .004 0 .006-.002.02-.01.044-.001.069-.002.198-.003.383-.003.554.001a7.547 7.547 0 011.505.187 3.745 3.745 0 01.277.09.135.135 0 00.068.024l.005.001.227.122a.74.74 0 01.23.214 1.136 1.136 0 01.216.595.014.014 0 00.014.006.479.479 0 00.069-.065c.056-.07.113-.13.17-.18a2.868 2.868 0 01.293-.197l.05-.05a.013.013 0 01.013-.004l.005.004a.012.012 0 01.003.006c.002.01-.002.02-.013.03a.51.51 0 01-.14.1.15.15 0 00-.03.02l-.251.2a.03.03 0 00-.004.002l-.163.184a.123.123 0 00-.03.088c.01.175.014.34.014.494a.4.4 0 00.021.13.046.046 0 01.003.021.354.354 0 01-.112.226.08.08 0 00-.015.019l-.032.053a3.028 3.028 0 01-.636 1.478c-.035.048-.05.114-.086.154a.103.103 0 00-.021.04c-.006.022-.011.034-.015.036h-.004l-.003-.001-.002-.003v-.004c.017-.05.048-.083.057-.128a.07.07 0 01.006-.02c.053-.1.113-.198.158-.305.16-.389.286-.73.376-1.023.067-.214.096-.441.087-.681a.151.151 0 00-.007-.044c-.008-.022.005-.038.002-.063a1.1 1.1 0 01.003-.272z" fill="#C2D1D3"></path><path d="M14.897 9.017c-.239.224-.455.445-.706.639-.247.19-.645.378-.956.32a.295.295 0 01-.177-.107 1.013 1.013 0 01-.036-.37.04.04 0 00-.028-.041l-.157-.046c.066-.147.1-.274.104-.38.01-.244-.157-.413-.382-.479-.36-.105-.787-.027-1.113.157-.133.074-.207.178-.322.31a.018.018 0 00-.003.021l.027.05-.167.075a.78.78 0 01-.13-.017 8.323 8.323 0 00-.884-.165 2.904 2.904 0 01-.358-.093c.005-.011.008-.014.008-.01.332.016.652-.04.961-.167l.58-.24a4.21 4.21 0 011.03-.283.022.022 0 00.018-.015c.019-.054.036-.117.07-.162.19-.258.71-.213 1.003-.188.567.05 1.195.155 1.501.697a.81.81 0 01.117.494z" fill="#081A2B"></path><path d="M12.837 9.412a1.53 1.53 0 00-.72-.397 1.582 1.582 0 00-.97.076l-.026-.05a.017.017 0 01-.002-.01c0-.004.002-.008.005-.01.115-.133.189-.237.322-.312.326-.183.753-.26 1.113-.156.225.066.391.235.382.48a1.072 1.072 0 01-.104.379zM5.37 8.521a.917.917 0 00-.046.283.482.482 0 00-.2.108c-.133.12-.184.297-.185.475-.001.09 0 .15.002.182a.252.252 0 00-.134.107l-.076.124a2.57 2.57 0 01.017-.565c.05-.37.225-.665.622-.714z" fill="#798B98"></path><path d="M5.324 8.804c0-.096.015-.19.046-.283.177-.016.318.032.423.141.225.237.28.51.328.834l.003.02a.02.02 0 01-.032.007c-.277-.268-.302-.747-.768-.719z" fill="#C2D1D3"></path><path d="M9.617 8.88c0-.003-.003 0-.008.01-.01 0-.018-.004-.022-.01a.041.041 0 01.03 0zM15.835 8.929a.013.013 0 01.001.008l-.001.003-.002.001h-.003l-.002-.002-.003-.008.002-.003.003-.002h.004l.002.003z" fill="#798B98"></path><path d="M12.838 9.412l.156.046a.04.04 0 01.028.041c-.012.116 0 .24.037.37a1.325 1.325 0 01-.245.098 2.936 2.936 0 01-.49.075 2.284 2.284 0 01-.642-.08.023.023 0 01-.009-.015v-.009l.105-.366a.016.016 0 01.018-.011c.297.076.592.07.885-.02a.443.443 0 00.158-.093.015.015 0 000-.008.014.014 0 00-.009-.011c-.002 0-.006 0-.01.005-.015-.004-.023-.002-.022.007a.442.442 0 01-.09.033 1.903 1.903 0 01-.803.019 4.297 4.297 0 01-.584-.146 3.239 3.239 0 00-.127-.038.862.862 0 01-.213-.143l.167-.075a1.582 1.582 0 011.531.185c.058.043.11.088.159.136z" fill="#C2D1D3"></path><path d="M3.605 9c.02.042.047.119.085.23.113.342.426.622.798.655a.068.068 0 01.062.067v.091a.033.033 0 01-.013.026 2.18 2.18 0 01-.346.222c-.016.009-.035.003-.056-.017.008.002.013.002.015 0a.012.012 0 00.004-.004.012.012 0 00.001-.006v-.006a.015.015 0 00-.004-.005l-.218-.187a.025.025 0 01-.006-.008c-.021-.037-.026-.062-.06-.084-.01-.008-.024-.042-.04-.065a1.871 1.871 0 01-.171-.3 1.951 1.951 0 01-.055-.168A.808.808 0 013.605 9zM6.852 10.057a.86.86 0 00.408.115c.029 0 .056-.007.082-.022a.013.013 0 00.005-.018 1.368 1.368 0 00-.064-.118c-.16-.148-.325-.185-.534-.228a.374.374 0 01-.131-.065l-.108-.147a1.599 1.599 0 01-.135-.499.01.01 0 01.01-.006.01.01 0 01.005.002l.351.202a.018.018 0 00.01.003c.226-.023.399-.028.519-.016a.637.637 0 01.544.46c.052.19.007.458-.154.593-.296.249-.67.053-.808-.256zM8.842 9.503c-.003.03.012.053.044.07a.018.018 0 01.008.008.019.019 0 01.001.012l-.005.017a.029.029 0 00.004.023c.058.094.034.233.185.24a.08.08 0 01.035.01c.122.067.198.116.227.147l.21.213c.05.052.119.088.206.11.01.011.023.02.038.026a.083.083 0 01-.015.044.028.028 0 00-.004.02c.019.12.067.222.144.307.037.04.06.065.068.076a1.289 1.289 0 00.095.114h-.002v.001l-.003.001h-.003c-.091-.082-.154-.147-.209-.19a.248.248 0 01-.07-.12.012.012 0 00-.006-.007.015.015 0 00-.006-.002H9.78l-.078.027a.1.1 0 01.036-.047.042.042 0 00.016-.027c.02-.129-.073-.184-.167-.245a.093.093 0 01-.021-.018 10.447 10.447 0 00-.183-.197.5.5 0 00-.198-.142c-.106-.033-.14-.036-.213-.105-.04-.038-.069-.107-.1-.174-.05-.106-.065-.195-.165-.272a2.94 2.94 0 00-.255-.165.034.034 0 01-.014-.017.033.033 0 010-.021l.002-.01a.014.014 0 01.022-.007l.38.3zM12.82 9.434a.033.033 0 01-.022.007c0-.01.006-.012.022-.007z" fill="#798B98"></path><path d="M9.757 10.354a.43.43 0 01-.207-.11l-.209-.214c-.03-.031-.105-.08-.227-.147a.08.08 0 00-.035-.01c-.15-.007-.127-.146-.185-.24a.03.03 0 01-.004-.023l.005-.016a.019.019 0 000-.012.018.018 0 00-.009-.01c-.032-.016-.047-.04-.044-.07.08.06.157.123.232.187.037.032.08.065.131.1.056.038.1.071.132.098a.853.853 0 00.05.037 1.35 1.35 0 01.248.252l.122.178zM4.941 9.57l.03.474c-.025-.01-.04 0-.047.029-.006-.003-.01-.001-.013.005-.003.006-.002.014.003.023a.448.448 0 01-.002.13c.003.104.012.194.03.269a20.494 20.494 0 00.117.708c.01.061.038.153.083.273.036.094.078.18.126.257.13.207.283.385.456.533.04.035.09.05.126.089.004.005.009.009.015.012.234.133.494.183.779.151a.705.705 0 00.274-.099.382.382 0 00.085-.066.016.016 0 01.016-.004.016.016 0 01.011.012l.038.339a1.28 1.28 0 01-1.191-.166 1.876 1.876 0 01-.484-.476c-.153-.22-.27-.45-.353-.69a4.436 4.436 0 01-.14-.516 13.62 13.62 0 01-.13-.69 3.439 3.439 0 01-.039-.368c.028-.043.053-.085.076-.123a.252.252 0 01.134-.107zM6.852 10.057a1.45 1.45 0 01-.256-.294.657.657 0 01-.086-.19l.108.148a.374.374 0 00.131.065c.209.043.374.08.534.228.004.004.026.043.064.119a.013.013 0 01-.005.017.155.155 0 01-.082.022.86.86 0 01-.408-.115z" fill="#C2D1D3"></path><path d="M4.972 10.055c.041.009.081.014.119.028.29.109.498.307.622.594.029.066.076.21.14.428a2.043 2.043 0 00-.592.007.012.012 0 00-.003.016c.047.076.117.199.211.366a1.857 1.857 0 00.21.275v.004a.007.007 0 01-.003.003.007.007 0 01-.004.001l-.013-.001a.024.024 0 01-.015-.006l-.14-.131-.002-.002a1.703 1.703 0 01-.229-.392c-.147-.346-.203-.669-.277-1.07-.006-.03-.026-.077-.024-.12z" fill="#C2D1D3"></path><path d="M4.924 10.073a.073.073 0 01-.01.028c-.005-.01-.006-.017-.003-.023.003-.006.007-.008.013-.005z" fill="#798B98"></path><path d="M8.016 10.704a.785.785 0 01-.21.612.827.827 0 01-.198.135.027.027 0 01-.016.003c-.015-.002-.035.005-.063.02-.02.011-.039-.001-.063.002a.516.516 0 01-.264-.035.104.104 0 00-.035-.008.03.03 0 01-.013-.004l-.16-.087c-.071-.144-.146-.29-.225-.439a1.188 1.188 0 01-.092-.275 7.976 7.976 0 01-.069-.327l.004-.002h.004c.002 0 .003.001.004.003.182.383.567.72 1.022.61a.83.83 0 00.374-.208zM12.784 14.197a.827.827 0 00-.136.003c-.174.03-.258.135-.25.316a.126.126 0 00.008.096c.036.074.102.096.19.121a2.002 2.002 0 01-.257.512c-.15.214-.26.367-.335.457-.014.018-.021.029-.02.034l-.002.006a.01.01 0 01-.006.005c-.008.004-.013.008-.014.014a.01.01 0 000 .005.01.01 0 00.002.004.012.012 0 00.004.003 4.833 4.833 0 01.8-.135c.002.001.003.002.003.004v.005a5.868 5.868 0 01-.124.038.068.068 0 00-.029.014c-.02.02-.045.007-.07.016a3.586 3.586 0 01-.305.072.362.362 0 00-.104.017.665.665 0 01-.158.002.618.618 0 00-.092.009.028.028 0 00-.008.007 2.028 2.028 0 00-.053.085.736.736 0 00-.083.625c.127.403.607.657.998.72.235.039.461.037.677-.005.34-.065.579-.247.718-.545.114-.245.053-.48.03-.735.454.296.698.902.374 1.393-.305.462-.869.574-1.382.554a4.382 4.382 0 01-.995-.145c-.217-.06-.464-.137-.739-.233-.113-.04-.365-.146-.757-.32a9.03 9.03 0 01-1.426-.8.406.406 0 01-.08-.084 1.707 1.707 0 00-.228-.441.4.4 0 01-.062-.204l.053-.372a.443.443 0 01.17.072l.085.06c.233.145.477.29.731.434.065.036.136.08.212.128.114.073.185.116.213.129a.161.161 0 01.033.028.032.032 0 00.022.008c.003 0 .006.001.008.003l.241.172a.044.044 0 00.058-.007.044.044 0 00.01-.02 1.822 1.822 0 00.032-.422l.117-.413a.027.027 0 000-.01.025.025 0 00-.011-.018.024.024 0 00-.01-.004c-.17-.023-.243-.107-.236-.275.005-.102.008-.16.01-.174a.347.347 0 01.11-.179c.076-.075.18-.155.242-.247a1.45 1.45 0 00.188-.382c.05-.162.052-.383.083-.534a.203.203 0 01.014-.043l.114-.249a1 1 0 00.072-.248.085.085 0 00-.005-.045 2.078 2.078 0 00-.545-.76 2.523 2.523 0 00-.367-.289c-.166-.097-.337-.09-.51.02a.052.052 0 00-.024.042c-.001.026-.01.058-.028.096a.009.009 0 01-.004.004h-.005a.01.01 0 01-.005-.002.01.01 0 01-.003-.005l-.018-.193a.068.068 0 00-.004-.019c-.04-.1-.007-.179.06-.248a.144.144 0 00.018-.024l.04-.069a.035.035 0 00.027-.016c.005-.008.006-.018.002-.03a.23.23 0 00-.105-.128.61.61 0 01-.166-.316c-.016-.082-.002-.188-.01-.261a.636.636 0 00-.08-.231l.078-.026a.013.013 0 01.01 0l.003.003a.012.012 0 01.002.004c.02.06.043.1.071.121.055.043.118.108.209.19h.005l.001-.002h.002l.001.001c0 .003-.032-.035-.096-.115a2.282 2.282 0 00-.068-.076.583.583 0 01-.144-.307.027.027 0 01.004-.02.083.083 0 00.015-.044l.094.073a4.053 4.053 0 01.33.465c.074.121.113.267.038.394a.027.027 0 000 .027c.012.021.04.041.052.064.016.03.048.075.095.134.048.059.078.096.092.11.063.067.127.124.193.172.113.082.296.148.404.21.16.093.3.226.417.399.01.015.03.029.032.042 0 .008.003.015.007.021.07.11.122.184.153.225.018.022.032.075.064.09a.017.017 0 01.01.015c0 .006.003.012.007.018.286.358.595.64.992 1.003a.028.028 0 01.006.01.028.028 0 01.002.01l.002.336zm-1.437-1.533a1.32 1.32 0 00-.084-.168.407.407 0 01-.063-.269v-.007a.014.014 0 00-.005-.006.013.013 0 00-.014 0 .084.084 0 01-.096-.008 8.905 8.905 0 00-.438-.307c-.049-.031-.097-.074-.154-.115a.027.027 0 01-.005-.005l-.095-.122a.007.007 0 00-.004-.002h-.005a.007.007 0 00-.002.005v.004a.526.526 0 00.09.136 1.3 1.3 0 00.29.238c.116.07.192.13.252.237.033.058.114.075.16.121.01.011.018.024.024.037a.987.987 0 00.143.24h.004a.006.006 0 00.003-.005v-.004zm-.688 4.437l.187-.061a.01.01 0 01.006 0 .01.01 0 01.005.003.01.01 0 01.003.005.01.01 0 01-.002.006c-.043.08.04.095.042.147a.843.843 0 00.058.115.01.01 0 00.013-.003.01.01 0 00.002-.006c-.006-.238-.073-.408-.195-.651a.598.598 0 00-.042-.064c-.035-.05-.038-.103-.007-.16a.012.012 0 00-.012-.018.012.012 0 00-.007.004c-.034.039-.04.09-.02.151l.134.313c.016.036.023.086-.01.107a2.862 2.862 0 00-.16.107v.003l.002.002h.003zm1.116.496a.217.217 0 00-.032-.087.43.43 0 01-.002-.396 5.65 5.65 0 01.137-.255c.002-.004.003-.009.002-.014a.02.02 0 00-.007-.012.015.015 0 00-.005-.003h-.006l-.006.001a2.74 2.74 0 00-.193.28c-.066.127-.06.266.017.416.017.034.043.06.078.08a.012.012 0 00.012 0 .012.012 0 00.005-.01z" fill="#C2D1D3"></path><path d="M4.833 11.884a2.219 2.219 0 00-.192-.409l-.2-.31a5.166 5.166 0 00-.212-.303c.104-.12.222-.22.354-.302a.02.02 0 01.02 0 .02.02 0 01.01.016 2.798 2.798 0 00.186.829.74.74 0 01.034.48z" fill="#798B98"></path><path d="M4.229 10.862c.075.1.146.2.212.303l.2.31c.077.128.14.264.192.41-.116.172-.247.24-.393.202-.128-.033-.23-.124-.306-.273-.153-.301-.095-.68.095-.952z" fill="#C2D1D3"></path><path d="M9.163 11.184l.007.01a.006.006 0 01-.003.005l-.003.001h-.003a.033.033 0 01-.007-.013v-.002l.001-.002.001-.001h.006v.002zM9.223 11.278l-.017-.018a.006.006 0 01-.002-.004l.001-.004a.006.006 0 01.004-.002l.005.001c.003.003.009.01.015.023a.004.004 0 01-.001.004h-.005zM9.252 11.308a.018.018 0 01-.01-.005.005.005 0 01.001-.008.006.006 0 01.004-.001l.004.001c.004.004.005.007.006.009v.002l-.001.001-.002.001h-.002zM9.3 11.37h.002v.001H9.3l-.002-.002-.002-.002H9.3l.002.002zM10.035 11.632a.463.463 0 00-.077-.175.23.23 0 01.105.129c.004.012.003.022-.002.03a.035.035 0 01-.026.016zM11.337 12.67a.983.983 0 01-.139-.237.128.128 0 00-.025-.037c-.045-.046-.126-.063-.159-.12a.625.625 0 00-.251-.239 1.299 1.299 0 01-.29-.238.526.526 0 01-.091-.14l.002-.003a.006.006 0 01.005-.001c.001 0 .003 0 .004.002l.095.122a.028.028 0 00.005.005c.057.04.105.083.154.115.131.086.277.188.438.307.03.023.062.025.096.007a.015.015 0 01.007-.001c.002 0 .005 0 .006.002a.014.014 0 01.005.006.014.014 0 01.002.007.408.408 0 00.062.268 1.284 1.284 0 01.085.173.006.006 0 01-.003.004.006.006 0 01-.004 0 .007.007 0 01-.004-.001z" fill="#798B98"></path><path d="M13.91 12.21a.054.054 0 01-.026.018h-.003a.005.005 0 01-.002-.002v-.003l.001-.002.025-.016h.004l.001.003v.002z" fill="#C2D1D3"></path><path d="M4.745 12.402c-.007.047.012.085.056.111.047.03.096.058.145.088a.059.059 0 01.02.02c.015.027.046.032.068.053.057.056.275.285.137.342-.27.113-.547.211-.83.296a1.758 1.758 0 01-.152-.968l.003-.003a.008.008 0 01.004 0 2 2 0 00.55.062z" fill="#F9FBFC"></path><path d="M5.41 12.852c.07.112.123.226.161.341a.86.86 0 01.036.21c.005.08.013.162.023.243a.589.589 0 00-.177-.084c-.025-.044-.177-.073-.225-.081a.417.417 0 00-.443.181l-.084.1a.023.023 0 01-.017.008c-.003 0-.006 0-.01-.002a1.767 1.767 0 01-.334-.456c.284-.085.56-.183.831-.295.138-.058-.08-.286-.137-.342-.022-.022-.053-.027-.068-.054a.058.058 0 00-.02-.02l-.145-.088c-.044-.026-.063-.063-.056-.11a.49.49 0 01.252.055.94.94 0 01.196.17c.074.079.146.153.217.224z" fill="#C2D1D3"></path><path d="M13.568 12.5a.04.04 0 01.01-.02s.001-.002.003-.002h.003l.002.003v.004l-.01.018-.003.002h-.003l-.002-.003V12.5z" fill="#798B98"></path><path d="M9.775 12.695a.027.027 0 01-.009.003h-.003a.005.005 0 01-.002-.003.005.005 0 01.001-.007c.004-.003.008-.005.01-.004h.004l.002.004v.004a.006.006 0 01-.003.003z" fill="#C2D1D3"></path><path d="M5.63 13.646a3.955 3.955 0 01-.023-.244.86.86 0 00-.036-.21 1.63 1.63 0 00-.16-.34c.303.121.512.328.626.62a1.86 1.86 0 01.13.601.006.006 0 01-.004.003H6.16a.006.006 0 01-.003-.002c-.149-.173-.305-.284-.526-.428zM5.453 13.562a1.399 1.399 0 00-.668.1.417.417 0 01.443-.181c.049.008.2.037.225.081z" fill="#798B98"></path><path d="M8.927 15.291c-.008-.015-.019-.023-.033-.021a.052.052 0 00-.03.014.055.055 0 00-.016.03 4.911 4.911 0 00-.047.37.144.144 0 00.014.076l.258.517a5.316 5.316 0 01-.907-.806 3.746 3.746 0 01-.727-1.22c.096.04.178.101.245.181a.113.113 0 00.02.018 12.074 12.074 0 001.156.779.024.024 0 00.02-.008.927.927 0 01.487-.816c.138-.112.24-.192.304-.24a.293.293 0 00.094-.12.034.034 0 00.002-.014l-.015-.238a.03.03 0 01.008-.022l.133-.144a.015.015 0 01.012-.005.015.015 0 01.011.005.018.018 0 01.006.013.019.019 0 01-.006.014l-.127.121a.022.022 0 00-.007.018l.004.1a.01.01 0 01-.001.004c-.007.01-.006.024.001.04.006.012.006.022 0 .03s-.005.019.002.033c.02.04-.041.13-.062.15-.097.089-.193.16-.265.25a2.608 2.608 0 01-.208.232l-.137.3a.097.097 0 01-.015.023.82.82 0 00-.174.336z" fill="#C2D1D3"></path><path d="M10.927 19.471c0 .026.007.05.021.073.168.28.335.595.482.849l.221.38-1.008.219a.01.01 0 00-.004.002.013.013 0 00-.003.004.012.012 0 00-.002.004v.005c.103.27.178.48.227.63a.097.097 0 01.005.046.018.018 0 01-.02.015.568.568 0 01-.114-.092 5.34 5.34 0 01-.148-.163.038.038 0 00-.018-.015.194.194 0 01-.086-.074c-.027-.041-.078-.124-.134-.172a2.534 2.534 0 01-.354-.374 5.564 5.564 0 00-.194-.246c-.072-.088-.13-.204-.199-.29a.195.195 0 00-.04-.039.868.868 0 01-.345-.408c-.04-.09-.107-.13-.19-.176a.098.098 0 01-.022-.018c-.075-.08-.107-.133-.187-.254a.125.125 0 00-.026-.028.918.918 0 01-.215-.258c-.036-.063-.08-.126-.126-.193a.116.116 0 00-.024-.026c-.07-.054-.199-.143-.278-.22-.178-.175-.274-.398-.398-.66a1.242 1.242 0 01-.091-.295l-.102-.423a.019.019 0 00-.018-.014H7.48a.06.06 0 01-.049-.027 6.486 6.486 0 01-.138-.223c-.04-.066-.084-.109-.131-.17a.172.172 0 00-.016-.017.374.374 0 01-.086-.105 1.149 1.149 0 00-.049-.098.064.064 0 01-.007-.02l-.05-.238a.103.103 0 00-.056-.072l-.308-.149a9.015 9.015 0 01-.107-.884c.154.19.403.21.572.38a.73.73 0 01.125.187c.06.144.122.287.185.43.004.01.01.02.02.034v-.02a1.092 1.092 0 00-.21-.516.466.466 0 00-.2-.246 15.664 15.664 0 00-.35-.19.06.06 0 01-.016-.012.359.359 0 00-.122-.086c-.002.004-.004.003-.009-.003a.021.021 0 01-.004-.01 3.443 3.443 0 01-.026-.5c.001-.257.069-.49.204-.697a.67.67 0 01.48-.313.021.021 0 01.024.018c0 .005.053.22.158.647.118.478.335.952.616 1.382.184.282.38.55.589.805l2.395 2.897a.063.063 0 01.013.027zm-3.625-4.085c.002-.002.003-.004.002-.006v-.002h-.002c-.002 0-.004.002-.005.006v.002l.002.001h.003zM5.888 14.29a.765.765 0 01-.515.137c-.046-.004-.13-.002-.17-.036a.64.64 0 01-.204-.377.258.258 0 01.212-.14c.24-.018.54.236.677.415z" fill="#F9FBFC"></path><path d="M14.703 14.202c.003.142-.056.228-.177.255a.419.419 0 01-.194-.014c-.13-.034-.27-.104-.393-.135a1.005 1.005 0 00-.572.027c-.204.07-.41.14-.583-.028a.058.058 0 00-.038-.016c-.157-.004-.273.07-.348.225-.008-.181.076-.286.25-.316a.828.828 0 01.136-.003.366.366 0 00.212.032c.174-.032.355-.096.524-.162.2-.08.405-.104.615-.058.11.024.233.063.36.113.067.027.137.054.208.08z" fill="#798B98"></path><path d="M4.999 14.014a.64.64 0 00.204.377c.04.033.124.032.17.036.188.016.36-.03.515-.138a1.87 1.87 0 01.305.482c0 .002 0 .003-.002.003l-.003.002h-.003c-.299-.107-.57-.06-.87.03-.068.02-.1.005-.15-.037-.23-.186-.35-.492-.166-.755z" fill="#C2D1D3"></path><path d="M14.508 15.046a.408.408 0 01-.246.03c-.288-.064-.56-.13-.849-.133-.174-.002-.303.022-.389.07-.164.094-.237.272-.21.47l.014.096a.034.034 0 01-.01.03l-.02.017-.002.002a.004.004 0 00.002.005h.022c.006 0 .012.003.017.006a.33.33 0 00.099.05.034.034 0 00.02 0 .12.12 0 00.055-.037c.214-.019.427.001.638.06.19.053.363.138.519.255.023.255.084.49-.03.735-.14.298-.378.48-.718.545a1.929 1.929 0 01-.677.005c-.39-.063-.871-.317-.998-.72a.735.735 0 01.084-.625c.03-.051.047-.08.052-.085a.03.03 0 01.02-.011.645.645 0 01.08-.005.662.662 0 00.158-.002.361.361 0 01.104-.017c.006 0 .011 0 .017-.002.158-.035.254-.058.289-.07.024-.009.05.004.07-.016a.068.068 0 01.028-.014 5.503 5.503 0 00.124-.038.006.006 0 000-.005.006.006 0 00-.002-.004h-.005a4.033 4.033 0 00-.335.075c-.11.03-.234.052-.376.068a.566.566 0 01-.085-.008.011.011 0 01-.004-.003.012.012 0 01-.002-.004v-.005c.001-.006.006-.01.014-.014a.012.012 0 00.006-.005.011.011 0 00.001-.007c0-.004.007-.015.021-.033.074-.09.186-.243.335-.457.11-.157.195-.328.257-.512a.524.524 0 01.168-.116.682.682 0 01.2-.047c.164-.017.292-.032.385-.046a.88.88 0 01.255.001c.239.035.46.103.663.203.14.07.224.165.241.318z" fill="#F9FBFC"></path><path d="M14.508 15.045c.03.302-.187.337-.417.29-.316-.066-.684-.169-.936.092-.032.033-.08.108-.144.225a.12.12 0 01-.055.036.036.036 0 01-.02 0 .328.328 0 01-.099-.049.027.027 0 00-.016-.006h-.023l-.002-.002v-.003s0-.002.002-.002l.019-.018a.034.034 0 00.01-.013.034.034 0 000-.016c0-.012-.005-.043-.012-.096-.028-.198.045-.376.21-.47.085-.049.214-.072.388-.07.29.003.56.069.848.134a.408.408 0 00.247-.032zM5.726 15.589l.05.104.02.04c.083.162.14.335.17.519-.383-.218-.714-.642-.651-1.105 0-.002 0-.004.002-.005a.009.009 0 01.01-.002l.004.004c.085.173.217.322.395.445z" fill="#C2D1D3"></path><path d="M7.175 15.752l-.12-.114c-.17-.17-.417-.191-.572-.381l.004-.039a.36.36 0 01.122.086c.004.005.01.009.015.012.118.062.235.125.352.19.086.048.152.13.199.246zM8.927 15.291c.004.015.003.023-.001.024l-.053.372a.4.4 0 00.062.204c.106.152.182.299.228.441a.17.17 0 01-.09-.055l-.258-.517a.144.144 0 01-.014-.077 4.9 4.9 0 01.047-.368.055.055 0 01.016-.03.051.051 0 01.03-.015c.014-.001.025.006.033.021zM7.302 15.386l-.002.002H7.3l-.002-.002v-.002c.001-.004.003-.006.005-.006h.001l.001.002c0 .002 0 .004-.002.006zM5.966 16.252a1.766 1.766 0 00-.17-.52c.004-.019-.003-.032-.02-.04l-.05-.104c.184-.034.373-.056.569-.066.004 0 .007 0 .01.002a.016.016 0 01.006.01c.07.262.094.527.07.795a.016.016 0 01-.016.015.806.806 0 01-.399-.092z" fill="#798B98"></path><path d="M11.651 20.773c.198.315.378.575.54.781.18.23.38.45.598.655.25.236.524.441.82.615.16.093.381.212.666.354.03.015.1.033.209.055-.276.12-.553.22-.832.298a5.697 5.697 0 01-1.031.193l-.348-.233a.035.035 0 01-.01-.009.223.223 0 00-.078-.052.035.035 0 01-.017-.017l-.005-.007a.03.03 0 00-.005-.007l-.115-.1a.094.094 0 01-.016-.018.827.827 0 00-.134-.17 3.473 3.473 0 01-.367-.345 4.207 4.207 0 01-.238-.327 13.75 13.75 0 01-.266-.486.179.179 0 00-.06-.067l-.314-.204a.033.033 0 01-.012-.015.287.287 0 00-.072-.086.098.098 0 01-.014-.015 1.76 1.76 0 00-.216-.252.023.023 0 00-.012-.013.083.083 0 00-.037-.009c-.003 0-.007 0-.01-.002a.016.016 0 01-.006-.008c-.003-.012-.011-.017-.023-.015a.025.025 0 01-.017-.004.46.46 0 00-.145-.058.133.133 0 01-.057-.024.257.257 0 01-.046-.044 1.073 1.073 0 00-.204-.293.208.208 0 01-.032-.042 3.141 3.141 0 01-.05-.098.678.678 0 00-.15-.186c-.108-.099-.225-.229-.292-.294a.48.48 0 01-.16-.328c-.006-.07-.089-.079-.137-.105a.095.095 0 01-.027-.021 5.708 5.708 0 00-.272-.291c-.1-.099-.168-.242-.267-.326a.919.919 0 00-.092-.073.075.075 0 01-.021-.019.182.182 0 00-.069-.058.046.046 0 01-.019-.016.132.132 0 00-.027-.032c-.073-.047-.087-.08-.129-.137a.01.01 0 00-.005-.004.01.01 0 00-.007 0 .01.01 0 00-.005.005.579.579 0 00.025.134c.137.375.285.858.436 1.284.063.178.109.305.139.384l.072.198c.015.045.032.099.05.162a8.036 8.036 0 00.072.234c.15.48.329.948.538 1.406.04.085.124.24.255.464.007.013.039.06.096.145.033.048.06.1.078.155-.867-.297-1.705-.836-2.237-1.593-.146-.208-.191-.401-.22-.685-.052-.499-.093-.841-.123-1.027l-.48-2.913a15.477 15.477 0 01-.127-1.026l.308.149a.104.104 0 01.056.072l.05.239a.064.064 0 00.007.02c.016.027.032.06.05.097a.374.374 0 00.085.105.17.17 0 01.016.017c.047.061.091.104.13.17.039.065.085.14.14.223a.059.059 0 00.048.027h.057a.019.019 0 01.018.014l.102.423c.022.115.053.214.091.295.124.262.22.486.398.66.08.077.207.166.278.22.01.008.017.016.024.026.046.068.09.13.126.193.059.103.13.189.215.258.01.008.019.018.026.028.08.12.112.175.187.254a.098.098 0 00.023.018c.082.046.15.086.188.176a.868.868 0 00.346.408c.015.011.029.024.04.04.068.085.127.201.2.289.08.097.144.179.193.246.1.136.257.293.354.375.056.047.107.13.134.17.024.037.053.061.087.075a.038.038 0 01.017.015c.004.006.054.061.149.164a.568.568 0 00.114.091.018.018 0 00.015-.006.02.02 0 00.004-.009.097.097 0 00-.005-.045 14.392 14.392 0 00-.227-.636l.002-.004a.01.01 0 01.003-.004.01.01 0 01.005-.002l1.007-.22z" fill="#C2D1D3"></path><path d="M7.384 16.288a.06.06 0 01.001-.02v.02z" fill="#081A2B"></path><path d="M10.655 17.093c.006-.006.059-.04.159-.104.033-.021.026-.071.01-.107a23.345 23.345 0 01-.134-.313c-.02-.062-.014-.112.02-.151a.012.012 0 01.007-.004c.003 0 .006 0 .009.002a.012.012 0 01.004.016c-.032.057-.03.11.006.16a.616.616 0 01.042.064c.122.243.189.413.195.65a.01.01 0 01-.008.01h-.007a.832.832 0 01-.058-.115c-.002-.053-.085-.067-.042-.147a.01.01 0 00-.006-.015.01.01 0 00-.006 0l-.187.061h-.003s-.002 0-.002-.002v-.005zM11.775 17.597l-.001.006a.011.011 0 01-.01.005l-.006-.001a.189.189 0 01-.078-.08c-.077-.15-.083-.29-.016-.416a2.705 2.705 0 01.192-.28.015.015 0 01.006-.002h.006l.005.004a.021.021 0 01.007.012c.001.005 0 .01-.002.014a5.65 5.65 0 00-.137.255.43.43 0 00.002.396c.022.042.033.07.032.087z" fill="#798B98"></path><path d="M12.62 23.724a5.976 5.976 0 01-2.843-.34.662.662 0 00-.078-.154 4.738 4.738 0 01-.096-.145 6.677 6.677 0 01-.255-.464 11.827 11.827 0 01-.61-1.64 2.973 2.973 0 00-.05-.162c-.03-.087-.055-.153-.072-.198-.03-.079-.076-.207-.14-.384-.15-.426-.298-.909-.436-1.284a.579.579 0 01-.024-.134.01.01 0 01.005-.004.01.01 0 01.007 0 .01.01 0 01.005.003c.042.057.056.09.129.137a.133.133 0 01.027.032.046.046 0 00.02.016c.024.01.047.03.068.058a.075.075 0 00.021.02c.016.009.047.033.092.072.099.084.166.227.267.326.071.069.162.166.272.29a.095.095 0 00.026.022c.05.026.132.035.138.105a.48.48 0 00.16.328c.067.065.184.195.292.293a.678.678 0 01.15.187l.05.098c.009.015.02.029.031.041.087.09.155.187.205.294.003.005.018.02.046.044.013.01.032.019.057.024a.458.458 0 01.145.058.025.025 0 00.017.004c.012-.002.02.003.023.015a.016.016 0 00.006.008.016.016 0 00.01.002c.01 0 .021.003.036.009a.023.023 0 01.013.013c.003.01.014.021.034.037.026.02.086.092.181.215l.014.015c.036.032.06.06.073.086.002.006.007.011.012.015l.313.204c.026.017.047.04.061.067.1.19.188.352.266.486.029.05.108.159.238.327.044.057.167.172.367.346a.823.823 0 01.134.169c.004.007.01.013.016.018l.115.1a.032.032 0 01.005.006l.005.008c.003.008.01.014.017.017a.224.224 0 01.078.052.035.035 0 00.01.009l.348.233zm-1.328-.046a.07.07 0 00-.005 0l-.002.003v.002c0 .001 0 .002.002.003h.002c.004 0 .006-.002.007-.004v-.003l-.002-.001h-.002z" fill="#F9FBFC"></path><path d="M14.484 23.233a1.067 1.067 0 01-.209-.055 11.96 11.96 0 01-.666-.354 4.512 4.512 0 01-.82-.615 5.988 5.988 0 01-.598-.655 9.283 9.283 0 01-.54-.781 285.15 285.15 0 01-.22-.38c-.148-.254-.315-.57-.483-.849a.137.137 0 01-.02-.072.039.039 0 01.02.013c.388.47.813.95 1.274 1.44.251.265.5.495.745.69.365.291.76.514 1.187.67a3.752 3.752 0 001.647.218.008.008 0 01.004.005v.006a2.344 2.344 0 01-.272.185c-.287.162-.583.317-.888.464-.02.01-.047.021-.081.034a.533.533 0 00-.08.036zM11.296 23.682c0 .003-.003.004-.007.005l-.002-.001-.002-.002v-.003l.002-.002.005-.001h.003l.001.002v.002z" fill="#798B98"></path></svg>`,
	"arcee": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M13.236 2.377L2.751 20.493H0L11.863 0l1.373 2.377zm3.554 6.156l-9.606 11.96H4.13L15.511 6.32l1.279 2.212zm6.908 11.96H14.05l8.406-2.151 1.242 2.15zm-3.42-5.922l-7.843 5.92H8.482l10.597-7.997 1.2 2.077z" fill="#008C8C"></path></svg>`,
	"morph": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M7.941 2c.23 0 .452.073.638.21.186.136.325.328.397.55l.593 1.814c.073.221.212.413.397.55.186.136.409.21.638.21h2.791c.23 0 .452-.074.638-.21a1.11 1.11 0 00.397-.55l.594-1.815a1.11 1.11 0 01.397-.55c.185-.136.408-.209.637-.209h1.7c.23 0 .453.073.639.21.185.136.324.328.397.55l.652 1.994c.118.361.41.635.77.728l2.957.752c.236.06.446.199.596.394.15.195.23.436.231.684v9.376c0 .248-.081.488-.231.684a1.09 1.09 0 01-.595.394l-2.957.752a1.086 1.086 0 00-.477.263 1.114 1.114 0 00-.293.465l-.653 1.994a1.11 1.11 0 01-.396.55c-.186.136-.41.21-.638.21h-1.702c-.229 0-.452-.073-.637-.21a1.11 1.11 0 01-.397-.55l-.364-1.11a1.131 1.131 0 01.15-1.002 1.074 1.074 0 01.885-.462h2.85c.29 0 .567-.116.772-.325.204-.208.32-.49.32-.785V6.444c0-.294-.116-.577-.32-.785a1.08 1.08 0 00-.771-.326h-3.273c-.29 0-.567.117-.772.326-.204.208-.32.49-.32.785v7.778c0 .295-.114.578-.319.786a1.08 1.08 0 01-.771.325h-2.182a1.08 1.08 0 01-.771-.325 1.122 1.122 0 01-.32-.786V6.444c0-.294-.115-.577-.32-.785a1.081 1.081 0 00-.77-.326H5.454c-.29 0-.567.117-.772.326-.204.208-.32.49-.32.785v11.112c0 .294.116.577.32.785.205.209.482.326.772.326h2.85a1.075 1.075 0 01.885.461 1.122 1.122 0 01.15 1.001l-.364 1.112a1.11 1.11 0 01-.397.55c-.185.136-.408.209-.637.209H6.24c-.229 0-.452-.073-.638-.21a1.11 1.11 0 01-.397-.55l-.652-1.994a1.114 1.114 0 00-.294-.465 1.086 1.086 0 00-.477-.263l-2.956-.752a1.09 1.09 0 01-.595-.394A1.124 1.124 0 010 16.688V7.312c0-.248.081-.489.231-.684.15-.195.36-.334.595-.394l2.957-.753c.178-.045.342-.136.477-.263.134-.127.235-.287.293-.464l.653-1.995a1.11 1.11 0 01.397-.55C5.788 2.075 6.01 2 6.24 2h1.701z" fill="#99D52A"></path></svg>`,
	"nousresearch": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M5.938 12.835c.127-.039.285.02.373.143.028.038.036.092.046.14.003.014-.02.033-.04.05-.124-.098-.24-.194-.354-.291-.011-.01-.016-.027-.025-.042zM8.396 9.412c.195-.032.39-.06.588-.05a.54.54 0 01.148.026c.202.071.402.147.601.224.028.01.05.036.075.055l-.013.027a9.203 9.203 0 01-.26-.089c-.115-.038-.213-.077-.315-.098-.25-.05-.25-.046-.292-.014l.574.144c.275.139.55.276.823.417.042.022.09.057.107.098.026.06.063.076.117.072.066-.006.132-.017.213-.027l-.04.086c.051.08.142.02.216.064-.074.13-.247.09-.334.199l.061.074-.12.087c0 .106-.038.168-.306.243l.026.085-.196.042.07.124h-.25l-.007.137c-.081-.01-.161-.018-.244-.027l-.053.123c-.027-.008-.052-.011-.073-.023-.067-.038-.128-.056-.195.006-.019.017-.063.014-.093.008-.026-.006-.05-.029-.07-.042-.11.095-.11.095-.208.003-.057.046-.12.074-.186.011-.063.027-.123-.02-.178-.014-.07.007-.097-.035-.133-.07l-.13.033c-.013-.236-.194-.19-.34-.203.005-.072.05-.092.095-.094a.474.474 0 01.159.022c.164.05.32.12.496.138.203.021.405.029.601-.015.265-.059.52-.149.707-.365.049-.056.083-.127.117-.195.019-.038.02-.084-.02-.116a1.397 1.397 0 00-.382-.217c.024.12-.031.182-.115.221 0 .014-.004.025 0 .03.08.115.084.16-.007.267a1.39 1.39 0 01-.218.211.477.477 0 01-.641-.05 1.36 1.36 0 01-.133-.152c-.078-.107-.076-.108-.033-.236-.165-.08-.128-.226-.104-.364.008-.05.028-.096.049-.163-.04.014-.067.017-.087.032a.897.897 0 00-.316.357c-.007.016-.01.034-.02.047-.012.015-.034.038-.045.035-.02-.006-.037-.027-.05-.045-.008-.012-.007-.032-.012-.057h-.126l.053-.172a14.82 14.82 0 00-.039-.049l.11-.284c-.06.026-.091.044-.124.051-.03.007-.064 0-.095 0 0-.031-.01-.07.004-.092.149-.22.305-.428.593-.476z"></path><path d="M8.06 10.788c-.003-.038-.004-.075.037-.062.016.006.034.048.028.067-.01.04-.038.032-.064-.005z"></path><path clip-rule="evenodd" d="M11.981.009c.226-.012.453-.011.679 0 .247.01.495.024.74.062.401.064.798.157 1.19.273.463.138.92.299 1.356.511a7.31 7.31 0 012.948 2.642c.292.469.536.963.739 1.479.219.556.446 1.11.623 1.683.204.654.329 1.326.458 1.997.097.504.182 1.01.29 1.511.156.722.329 1.44.494 2.16.186.812.4 1.615.63 2.415.102.355.193.713.282 1.072.11.436.202.876.254 1.323.031.278.066.557.073.837a7.56 7.56 0 01-.017.88c-.037.413-.1.818-.226 1.212a5.017 5.017 0 01-.915 1.649l-.13.156.018.023c.043-.023.088-.041.127-.068.2-.138.373-.307.531-.49.4-.46.721-.973.975-1.529a3.59 3.59 0 00.325-1.72c-.024-.424-.097-.834-.3-1.213-.013-.027-.015-.06-.03-.121.05.035.082.048.101.072.107.13.22.258.315.398.33.494.46 1.052.486 1.64a3.75 3.75 0 01-.47 1.97c-.36.655-.887 1.14-1.526 1.506-.193.111-.394.21-.595.308-.157.078-.248.211-.318.365a.522.522 0 00-.033.406.359.359 0 01.013.139c-.005.077-.077.155-.14.162-.054.006-.125-.043-.15-.116a1.206 1.206 0 01-.06-.233c-.04-.314-.155-.6-.308-.87a3.906 3.906 0 00-.73-.91 2.129 2.129 0 00-.897-.524 4.093 4.093 0 00-.692-.131c-.075-.008-.15-.04-.22.01.18.06.363.11.538.18.434.173.82.43 1.18.728.308.255.58.543.794.884.098.155.186.315.227.496.027.123.042.25.067.375.013.062-.002.109-.053.144-.047.033-.122.034-.163-.01a.455.455 0 01-.08-.14c-.03-.073-.038-.159-.078-.225a7.314 7.314 0 00-1.423-1.664c-.16-.137-.329-.26-.537-.323-.376-.114-.753-.203-1.15-.154-.213.025-.427.032-.64.053a1.6 1.6 0 00-.736.278 5.14 5.14 0 00-.834.72c-.329.342-.642.699-.955 1.055-.136.155-.264.319-.314.531a5.227 5.227 0 00-.012.051.096.096 0 01-.09.076h-.31c-.046 0-.082-.048-.072-.094.023-.108.045-.216.07-.324.075-.325.19-.635.368-.917.024-.039.04-.088.104-.08l.01.049.027.077c.28-.435.571-.834.996-1.135.283-.204.584-.378.89-.55a.196.196 0 00-.098-.002c-.162.043-.325.084-.485.134-.402.124-.764.33-1.11.566-.147.1-.298.193-.414.333a7.314 7.314 0 00-1.07 1.767.845.845 0 00-.04.12.075.075 0 01-.072.056h-.494c-.04 0-.062-.051-.036-.082.123-.14.246-.282.377-.415.275-.281.58-.532.777-.884.027-.048.063-.09.095-.135.238-.333.54-.607.818-.902.082-.086.175-.16.26-.24.029-.027.053-.057.079-.085l-.018-.025-.135.041c-.034.017-.07.031-.102.05-.248.144-.494.292-.743.433-.408.23-.825.439-1.209.711-.281.2-.591.358-.889.533-.02.012-.044.015-.08.028-.015-.135.143-.201.108-.336-.033.014-.064.02-.085.038-.111.096-.227.19-.328.296-.148.157-.284.325-.425.488-.125.143-.25.286-.373.431A.153.153 0 019.89 24H8.762a.316.316 0 00.016-.042c.028-.09.085-.172.083-.28-.091-.018-.162.001-.212.077a4.45 4.45 0 00-.136.215c-.01.016-.024.03-.042.03h-.093c-.019 0-.029-.022-.017-.037.071-.088.14-.178.209-.268.001-.002-.006-.012-.012-.024-.014.004-.03.006-.045.013-.176.09-.352.181-.527.274a.363.363 0 01-.168.042H5.202c-.026 0-.039-.036-.019-.053.21-.178.402-.374.558-.605.335-.496.538-1.047.667-1.629.004-.02-.003-.043-.006-.091-.037.048-.059.072-.076.1a1.943 1.943 0 01-.334.415c-.28.258-.59.448-.983.464-.297.012-.588 0-.865-.127-.46-.21-.722-.57-.794-1.072-.025-.17-.017-.171-.182-.219A3.513 3.513 0 011.97 20.6a2.286 2.286 0 01-.808-1.13 3.569 3.569 0 01-.16-1.245c.002-.034.016-.067.024-.1.032.023.046.043.05.066.033.153.059.308.096.46.086.355.257.664.516.92.258.256.571.419.91.532.358.118.717.138 1.07-.016a1.89 1.89 0 00.621-.452c.328-.348.533-.76.648-1.223.009-.034.005-.071.007-.11-.015.006-.026.006-.03.011-.031.05-.064.1-.093.152-.284.502-.679.887-1.196 1.135-.351.17-.718.255-1.11.159a1.607 1.607 0 01-.971-.64 2.006 2.006 0 01-.368-.924 2.903 2.903 0 01.02-.886c.05-.439.466-1.17.742-1.271-.02.063-.035.112-.053.16-.043.116-.097.227-.13.345a1.901 1.901 0 00-.05.82c.033.212.09.416.204.6.147.236.346.407.62.465.11.023.225.014.338.018a.576.576 0 00.386-.131c.164-.128.282-.292.366-.481.168-.375.24-.777.309-1.179.05-.296.093-.594.133-.893.039-.281.071-.563.104-.845.026-.232.048-.464.074-.696.024-.228.052-.455.076-.683.024-.227.047-.455.069-.683.013-.14.022-.28.034-.42l.037-.417c.022-.25.041-.5.065-.748.008-.082-.02-.132-.09-.177a2.46 2.46 0 01-.492-.418c-.1-.109-.188-.228-.282-.342-.035-.042-.056-.097-.116-.118a2.084 2.084 0 00.275.597c.06.092.131.176.196.265.063.086.182.115.234.226-.028.003-.046.01-.06.006a4.74 4.74 0 01-.22-.057 2.71 2.71 0 01-1.287-.819c-.435-.487-.656-1.076-.71-1.723a5.206 5.206 0 01.014-1.06c.072-.602.22-1.186.45-1.745.155-.376.338-.741.526-1.102.205-.393.466-.75.765-1.076.512-.559 1.104-1.024 1.726-1.448.717-.49 1.478-.898 2.277-1.233C8.244.828 8.767.632 9.31.494c.655-.166 1.31-.33 1.982-.415.229-.03.458-.058.688-.07zm-1.847 22.82c-.07.06-.147.111-.207.18-.238.27-.464.549-.668.869l-.044.108a.177.177 0 00.093-.057c.174-.19.351-.378.519-.574.104-.122.195-.255.288-.386.024-.034.03-.08.046-.12l-.027-.02zm1.65-3.695a5.51 5.51 0 00-.653.593l-.37.386a.963.963 0 01-.377.25 1.372 1.372 0 01-.467.09c-.044 0-.087.006-.151.012.028.058.043.097.064.131.15.242.301.482.45.724.136.22.276.438.399.666.068.125.105.267.156.404.077.027.14-.018.202-.048.29-.135.579-.274.867-.412.213-.101.437-.186.636-.31.347-.215.68-.455 1.018-.685.015-.01.026-.028.042-.046-.023-.019-.038-.037-.056-.044-.287-.111-.527-.3-.77-.482a5.319 5.319 0 01-.506-.42 1.757 1.757 0 01-.41-.653c-.019-.049-.045-.095-.075-.156zm-5.847.264c-.06.096-.097.194-.132.293a3.38 3.38 0 01-.555 1.01c-.2.25-.455.412-.762.493-.23.06-.464.076-.7.07-.048-.002-.097.002-.158.005.016.04.021.066.035.085.1.145.23.246.4.295.157.046.316.034.498.023.181-.037.343-.115.485-.234.238-.199.402-.454.536-.732.175-.363.264-.751.342-1.144.01-.053.008-.11.011-.164zm14.945-4.586c.008.029.016.057.027.107.024.155.051.31.072.464.03.219.067.437.078.657.017.344.027.689-.014 1.033-.037.315-.063.633-.116.946a6.153 6.153 0 01-.46 1.518c-.008.018-.01.039-.02.082.047-.03.077-.042.098-.064.085-.083.17-.167.248-.255.271-.305.458-.66.596-1.043.18-.498.228-1.011.145-1.531-.103-.65-.33-1.263-.597-1.881a9.055 9.055 0 00-.024-.055l-.033.022zM5.797 8.29a.26.26 0 00.018.153c.124.251.25.501.379.75.025.049.066.09.03.163-.284.06-.578.119-.88.255.059.038.097.06.132.087.042.032.112.058.09.12-.01.033-.075.048-.117.072.017.01.043.021.067.036.166.102.33.207.447.368.138.192.229.404.188.644-.079.469-.306.85-.69 1.132-.054.04-.106.083-.161.122a.243.243 0 00-.103.245.77.77 0 00.055.195c.083.196.22.35.375.492.083.076.159.164.222.257a.37.37 0 01.025.377c-.023.05-.05.099-.076.148-.03.06-.028.111.022.162.041.042.08.089.112.138.038.058.078.079.147.05a.486.486 0 01.333-.006c.16.046.302.126.444.21.13.077.264.149.4.219.067.035.14.05.219.026.071-.022.124.01.145.076.02.064-.003.108-.074.139-.07.03-.137.063-.209.088-.1.035-.201.073-.314.077-.013-.107.11-.088.127-.159-.206-.126-.643-.145-.801-.034.063.112.035.21-.096.313-.13-.1-.025-.202.002-.3a.209.209 0 00-.249.17c-.015.101.067.216.178.224.108.007.218-.005.326-.012.06-.005.12-.027.199 0-.103.123-.248.127-.357.19.002.05.07.086.019.131-.053.048-.095-.001-.132-.03-.08-.063-.16-.126-.231-.197a.474.474 0 01-.157-.311.52.52 0 00-.043-.172c-.032-.074-.032-.137.033-.19-.018-.03-.028-.053-.045-.072a1.222 1.222 0 01-.196-.369c-.053-.137-.046-.264.048-.381.024-.03.05-.06.064-.095a.664.664 0 00.047-.168c.017-.165-.064-.287-.182-.387-.186-.156-.36-.322-.46-.551-.005-.011-.024-.017-.037-.026-.011.017-.024.027-.025.038-.019.185-.045.37-.052.557-.014.377.058.743.162 1.104.118.41.289.798.488 1.173.267.502.537 1.002.812 1.5.055.098.13.189.208.27.198.202.452.272.724.273.202 0 .404-.006.605-.026.295-.03.59-.073.884-.113.183-.025.365-.057.548-.08.21-.026.38.073.522.21.16.156.305.327.447.5.22.265.397.56.554.867.05.098.07.1.147.03.13-.121.26-.242.394-.36.067-.059.088-.12.067-.213a3.535 3.535 0 01-.085-.796c.002-.157.006-.314.018-.471.015-.224.03-.45.06-.672a59.114 59.114 0 01.362-2.298c.087-.493.182-.984.268-1.477.06-.347.118-.694.162-1.043.034-.273.055-.55.063-.825.011-.332.003-.665.002-.998 0-.077.004-.155-.01-.23-.028-.142-.01-.155-.162-.19a5.826 5.826 0 00-.607-.107c-.146-.018-.207-.053-.221-.19-.006-.049-.025-.098-.041-.146-.009-.025-.024-.048-.046-.09l-.025.264c-.009.096-.029.116-.127.115-.055 0-.11-.008-.164-.008-.476 0-.952-.008-1.426.032-.095.008-.173-.015-.226-.103-.04-.066-.088-.126-.134-.186-.063-.084-.086-.093-.182-.06-.195.068-.388.138-.582.21a2.71 2.71 0 00-.675.394.986.986 0 01-.323.168c-.033.01-.07.008-.127.013.02-.066.024-.114.047-.15.064-.105.135-.205.205-.306.023-.033.049-.063.073-.095l-.015-.023-.201.037c-.146.04-.296.07-.437.122-.148.053-.266.023-.386-.072a3.623 3.623 0 01-.733-.786l-.093-.132zm8.592 8.963l-.147.09c-.22.134-.44.266-.659.402-.093.058-.184.12-.27.188-.085.07-.124.161-.072.272.047.1.093.2.147.294.047.08.124.138.213.147.11.01.228.012.336-.012.217-.05.372-.205.528-.357a.291.291 0 00.087-.308c-.046-.18-.079-.365-.118-.547-.011-.052-.027-.103-.045-.169zm-.257-2.409c-.12.291-.205.597-.325.91-.151.433-.294.87-.435 1.323.036-.01.054-.01.067-.018.261-.16.522-.324.785-.484.054-.033.071-.078.065-.138-.012-.13-.024-.262-.034-.393l-.068-.886c-.008-.103-.02-.206-.029-.31-.009 0-.017-.002-.026-.004zm3.081-8.13l.099.285c.08.231.159.463.24.714l.58 1.952c.187.63.372 1.262.558 1.893.114.382.235.762.343 1.146.072.257.126.519.186.799.044.206.087.413.127.64.034.106.023.226.077.325l.025-.006-.068-.362c-.038-.206-.077-.412-.113-.638-.015-.07-.029-.141-.046-.211-.095-.396-.177-.796-.29-1.187-.196-.685-.413-1.364-.618-2.046-.165-.549-.322-1.1-.488-1.648-.069-.227-.15-.45-.226-.695l-.117-.336c-.037-.107-.075-.216-.115-.322-.04-.106-.084-.21-.127-.314a7.558 7.558 0 01-.027.01zM6.225 14.304c-.063-.001-.115.014-.134.083a.35.35 0 00.41.012 4.533 4.533 0 00-.276-.095zM5.23 11.98c-.026-.027-.057-.048-.075.002-.012.032-.007.07-.01.113.082-.037.082-.037.085-.115zm.062-1.189a.135.135 0 00-.088.056.197.197 0 00-.025.11c.005.152.01.306.026.457a.751.751 0 00.066.218c.061.136.157.167.288.101.055-.027.06-.054.025-.11a4.52 4.52 0 01-.129-.211c-.015-.068-.066-.131-.033-.207.04-.09-.076-.116-.074-.19V10.874c-.003-.038-.006-.087-.056-.083zm-.017-.968a.867.867 0 00-.467.127c-.076.045-.084.07-.05.158.034.087.07.173.115.254.064.117.09.125.21.077a.657.657 0 01.336-.053c.202.022.357.136.504.264l.092.077c.007-.006.014-.013.022-.018-.019-.105-.035-.226-.149-.264-.157-.053-.324-.075-.508-.117l-.24-.005c.24-.169.452-.044.687.009-.063-.115-.153-.147-.23-.193-.082-.05-.17-.092-.25-.144-.06-.037-.12-.08-.072-.172zm10.233.325c-.23-.01-.427.08-.608.211-.034.026-.06.065-.105.117.087.026.15.046.232.065.044-.015.088-.03.13-.046.306-.114.61-.115.904.031.126.063.237.04.366-.005-.02-.031-.03-.054-.045-.071a.986.986 0 00-.448-.273c-.14-.044-.284-.024-.426-.03zM7.99 6.483a.308.308 0 00.002.133c.08.321.156.643.242.962.104.387.27.75.456 1.103.02.037.061.08.098.087a.404.404 0 00.253-.051l-.472-.84c-.23-.448-.405-.92-.579-1.394zM10.397.497c-.2-.008-.405.004-.603.034-.236.035-.47.087-.7.152-.287.08-.569.18-.852.273-.04.013-.074.038-.11.058.028.014.05.018.07.014.287-.068.58-.085.873-.09.134-.002.269.009.402.025.19.024.382.048.57.09.456.104.874.3 1.265.556.464.306.888.66 1.257 1.078.205.232.395.475.56.739.17.274.315.561.449.856.273.601.456 1.232.6 1.876.04.173.07.348.1.524.017.104.065.167.17.19.122.028.2.105.22.251-.003.102-.06.174-.129.24a1.065 1.065 0 00-.268.358.164.164 0 00.083-.039c.08-.086.162-.172.235-.265a.56.56 0 00.13-.333c.009-.05.022-.1.024-.15.007-.124-.017-.15-.143-.168-.025-.004-.049-.014-.073-.015-.082-.007-.125-.063-.137-.131-.033-.198-.004-.355.247-.408.086-.018.174-.03.26-.042.158-.023.315-.053.473-.067.14-.012.19.033.226.167.008.029.018.057.021.087.019.179-.008.225-.141.288-.027.013-.055.024-.078.042a.148.148 0 00-.051.067c-.039.144.073.382.206.445l.673.32c.023.011.05.015.075.023l.018-.026c-.015-.008-.032-.013-.044-.024a2.27 2.27 0 00-.544-.32 4.898 4.898 0 00-.173-.075.203.203 0 01-.126-.191c-.003-.085.045-.154.128-.187l.059-.025c.099-.044.118-.076.112-.187a.384.384 0 00-.008-.063c-.067-.294-.123-.59-.205-.88a9.478 9.478 0 00-.826-2.036 7.465 7.465 0 00-1.39-1.805 4.536 4.536 0 00-1.177-.824 3.656 3.656 0 00-1.016-.328 6.155 6.155 0 00-.712-.074zm6.719 5.955c.01.014.018.028.038.034l-.022-.044-.016.01zM4.103 3.917a.062.062 0 01-.03.012.455.455 0 01-.04.039c-.01.01-.02.02-.045.04l-.363.354c-.088.085-.17.178-.266.253-.284.22-.425.53-.544.855a.132.132 0 00-.007.071c.013.055.033.108.052.168l.074.026c-.017.056-.03.105-.047.152-.058.164-.118.327-.175.491-.005.015.008.036.019.077.08-.175.158-.33.225-.489.228-.544.484-1.074.819-1.561.09-.133.182-.266.283-.401.004-.006.007-.013.022-.03.001-.016.003-.032.015-.04l.008-.017zm12.976 2.408a.023.023 0 01.009.019.073.073 0 00-.006.01.188.188 0 00.007.02l.018.022c.002-.007.007-.016.005-.021-.003-.01-.012-.018-.02-.038a1.331 1.331 0 01-.013-.012zM4.199 4.48c-.003.004-.008.008-.027.014-.005.013-.011.025-.031.047a2.085 2.085 0 01-.124.167c-.048.07-.116.055-.181.041-.134-.028-.228.016-.287.143-.089.187-.187.37-.273.56-.049.108-.11.216-.118.36.081.003.154.007.228.008h.228a2.563 2.563 0 01-.079.264c-.01.052-.022.103-.033.155l.02.004c.018-.046.037-.092.067-.153.066-.142.13-.285.2-.426.02-.04.034-.1.116-.092 0 .043.004.084 0 .124-.005.045-.017.09-.028.143.141.043.086.174.115.269.102-.022.104-.195.248-.144v.205l.017.002.439-1.059c-.13 0-.246-.02-.358.033-.024.011-.058-.001-.108-.004.075-.15.139-.278.211-.417a.128.128 0 01.025-.036c0-.015-.001-.03.008-.038l.006-.02c-.005.006-.01.011-.028.017-.004.012-.009.024-.026.045a.085.085 0 01-.032.033c-.123.157-.09.164-.258.106-.079-.027-.078-.028-.047-.144.028-.046.056-.093.098-.15 0-.016-.001-.032.007-.042L4.2 4.48zm2.073-.67c-.003.006-.007.011-.027.016-.094.125-.194.246-.28.377-.155.238-.301.481-.451.723-.14.224-.345.368-.575.481-.017.008-.04.006-.079.011.012-.059.016-.109.033-.153a6.076 6.076 0 01.229-.518l-.007-.02a.138.138 0 01-.035.025c-.028.05-.055.1-.093.164-.26.424-.443.817-.442.95.024.004.048.011.073.013.177.013.188.007.26-.165.03-.07.077-.12.147-.15l.175-.07c.044-.018.085-.057.146-.032.003.05-.01.11.014.145.042.062.044.125.047.193.002.049.017.098.026.147.029-.034.039-.065.05-.097.142-.39.277-.782.428-1.17.1-.256.22-.504.33-.756.013-.03.013-.067.03-.092V3.81zm3.987-.34c0 .045.01.084.021.123.042.16.094.318.124.48.024.133.023.27.028.406 0 .033-.019.067-.032.11-.094-.058-.047-.158-.106-.215h-.125c-.015.072-.01.152-.046.2-.066.085-.155.154-.236.227-.043.038-.078.018-.103-.025l-.046-.087c-.065.035-.117.069-.172.093-.116.051-.235.095-.35.147-.085.038-.09.053-.07.147.014.075.034.148.047.223.013.072.05.109.123.124.233.05.462.115.657.265.058-.102.058-.102.168-.151.03-.014.06-.03.092-.042.08-.03.115-.017.15.06.023.048.041.098.066.158.06-.14-.042-.267.017-.416.157.18.24.39.375.567a.235.235 0 00.022-.098c.002-.124 0-.247.002-.371 0-.034.013-.067.02-.1l.032-.003c.11.155.13.354.226.52a3.036 3.036 0 00-.01-.392c-.004-.045 0-.074.05-.088.08.036.116.14.215.158-.03-.275-.423-1.137-.798-1.635-.114-.127-.2-.28-.34-.386zm-2.667.696c-.019.034-.03.05-.037.067-.061.185-.125.37-.18.556-.031.105-.087.169-.195.19-.09.019-.178.052-.268.073-.038.009-.089.015-.118-.003-.024-.016-.025-.069-.036-.106-.064.076-.082.087-.17.047-.133-.062-.262-.135-.393-.201-.048-.025-.093-.063-.17-.03-.043.12-.091.25-.137.382-.099.28-.087.242.095.453.046.048.102.03.154.023.054-.009.106-.03.16-.036.13-.013.26-.08.367-.015.204-.064.387-.122.571-.178.05-.015.089.005.114.054.022.042.034.093.082.121.038-.056-.013-.128.063-.178l.14.241-.042-1.46zm.278.358c-.096-.01-.107.01-.11.108-.002.038-.003.078.002.115.03.2.099.386.174.57.002.006.012.01.022.015l.078-.05c.052.036.081.088.153.088.205-.002.41.014.616.012.099-.001.158.042.205.12.018.03.024.077.088.066l-.08-.394c-.05-.195-.085-.395-.172-.589-.057.057-.114.068-.18.046a.72.72 0 00-.135-.028c-.22-.028-.44-.059-.66-.08zm10.254-1.727c.089.163.155.316.139.491-.016.168.026.342-.044.516-.047-.033-.088-.082-.112-.075-.117.035-.164-.057-.227-.115a4.772 4.772 0 01-.286-.29l-.104-.113a4.856 4.856 0 01-.023.019c.035.046.07.093.11.156.04.064.084.127.122.193.034.058.065.118.031.205-.082-.01-.164-.019-.246-.032-.06-.01-.101 0-.124.07-.031.098-.037.096-.15.09.02.042.036.08.057.116.041.074.03.138-.03.196-.06.06-.118.122-.178.181a.175.175 0 01-.185.046c-.222-.061-.447-.113-.67-.174-.032-.009-.063-.04-.086-.068-.03-.04-.052-.087-.08-.13-.044-.07-.09-.138-.136-.207a.18.18 0 00-.014.105c.012.127.03.253.035.38.005.1-.024.12-.121.104-.104-.017-.206-.04-.31-.058-.064-.012-.131-.028-.202.03l.081.208c.09 0 .166-.01.237.002a.819.819 0 01.458.251c.078.083.154.168.241.26l.018-.005c-.004-.006-.008-.013-.01-.04.014-.056-.062-.118.018-.178.031.03.064.057.088.09.058.078.111.159.169.257l.089.141.024-.013a2093.819 2093.819 0 01-.427-.934c.055.007.083.007.108.016.193.07.385.142.577.216.074.028.147.06.219.094.062.028.112.018.157-.033.05-.056.102-.112.154-.167.05-.051.095-.046.132.014.016.025.026.053.04.08.071.138.143.277.217.433l.159.308.025-.011c-.044-.106-.07-.218-.138-.334-.057-.182-.168-.346-.206-.545.136.034.362.326.567.732l.057.074.018-.011a1.563 1.563 0 01-.052-.127c-.046-.145-.097-.29-.136-.436-.022-.083-.036-.173.022-.26l.109.058-.026-.207.027-.016c.022.02.05.036.065.06.073.108.143.22.215.33.01.016.029.029.043.043-.036-.217-.2-.38-.229-.626l.155.112c.014-.166.012-.319.042-.465.032-.158-.023-.297-.063-.445.024.004.036.006.055.025.092.124.183.249.277.371.02.027.05.047.069.087l.04.063.019-.015a.293.293 0 01-.053-.082 27.922 27.922 0 01-.332-.49c-.221-.311-.363-.467-.485-.521zm-6.57.327c-.003.161.092.275.069.415l-.368.087c.09.139.032.237-.052.331-.05.057-.092.122-.143.178-.037.04-.046.078-.018.126l.16.275c.029.048.072.066.128.064.076-.003.152 0 .228-.001.116-.003.216.022.275.137.006.014.02.024.044.052.004-.059-.003-.098.01-.13.016-.04.04-.099.072-.108.084-.023.173-.024.26-.03.013-.001.027.018.04.029l.071.065c.019-.11-.082-.198-.024-.31l.126.04c-.026-.123-.07-.245-.071-.366 0-.123.051-.243.115-.36.107.062.16.156.234.253.183.265.36.533.494.834.165-.078.27.068.407.088-.003-.106-.133-.441-.197-.492a.142.142 0 00-.102-.028c-.06.011-.119.039-.191.063-.025-.039-.056-.078-.077-.122a3.936 3.936 0 00-.473-.783c-.076-.094-.16-.182-.228-.26l-.391.285c-.049.035-.094.03-.132-.017l-.169-.207c-.025-.03-.053-.059-.097-.108z"></path></svg>`,
	"liquid": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M12.028 8.546l-.008.005 3.03 5.25a3.94 3.94 0 01.643 2.162c0 .754-.212 1.46-.58 2.062l6.173-1.991L11.63 0 9.304 3.872l2.724 4.674zM6.837 24l4.85-4.053h-.013c-2.219 0-4.017-1.784-4.017-3.984 0-.794.235-1.534.64-2.156l2.865-4.976-2.381-4.087L2 16.034 6.83 24h.007zM13.737 19.382h-.001L8.222 24h8.182l4.148-6.769-6.815 2.151z"></path></svg>`,
	"relace": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M23 23H1V1h22v22zM2.962 15.232c1.969.3 5.028.42 7.78-.171.904-.195 1.743-.46 2.49-.803-1.395-3.4-1.675-5.766-1.264-7.378.466-1.823 1.799-2.59 2.998-2.602h.01c.688 0 2.117.177 3.081 1.35 1.003 1.22 1.216 3.152.26 5.991-.504 1.493-1.437 2.616-2.594 3.456 1.323 2.993 2.11 4.498 2.588 5.284.223.367.372.564.467.679h2.26V2.962H2.962v12.27zm11.05.827c-.912.413-1.887.711-2.857.92-2.91.626-6.059.527-8.193.234v3.825h13.471c-.527-.92-1.287-2.424-2.421-4.98zm.97-9.82c-.323.005-.87.181-1.112 1.127-.25.975-.161 2.776 1.055 5.84.705-.598 1.233-1.329 1.531-2.213.868-2.576.455-3.67.086-4.119-.406-.494-1.09-.633-1.56-.634z"></path></svg>`,
	"inception": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M14.767 1H7.884L1 7.883v6.884h6.884V7.883h6.883V1zM9.234 23h6.882L23 16.116V9.233h-6.884v6.883H9.234V23z"></path></svg>`,
	"ibm": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path clip-rule="evenodd" d="M24 16.333V17h-3.158v-.667H24zm-7.579 0V17h-3.158v-.667h3.158zm2.464 0L18.63 17l-.25-.667h.504zm-7.075 0a2.528 2.528 0 01-1.717.667h-5.04v-.667h6.757zm-7.389 0V17H0v-.667h4.421zm12-1.333v.667h-3.158V15h3.158zm2.958 0l-.246.667h-1L17.885 15h1.494zm-6.937 0c-.057.237-.148.46-.265.667H5.053V15h7.39zm-8.02 0v.667H0V15h4.421zM24 15v.667h-3.158V15H24zm-1.263-1.333v.666h-1.895v-.666h1.895zm-6.316 0v.666h-1.895v-.666h1.895zm3.453 0l-.248.666h-1.989l-.25-.666h2.487zm-7.52 0c.056.212.088.435.088.666h-2.337v-.666h2.249zm-4.143 0v.666H6.316v-.666H8.21zm-5.053 0v.666H1.263v-.666h1.895zm19.579-1.334V13h-1.895v-.667h1.895zm-6.316 0V13h-1.895v-.667h1.895zm3.948 0l-.247.667h-2.987l-.245-.667h3.48zm-8.792 0c.218.188.405.414.55.667H6.315v-.667h5.26zm-8.42 0V13H1.264v-.667h1.895zM18.456 11l.177.539.176-.539h3.929v.667h-1.895v-.613l-.215.613H16.63l-.209-.613v.613h-1.895V11h3.929zM3.158 11v.667H1.263V11h1.895zm8.968 0a2.555 2.555 0 01-.55.667h-5.26V11h5.81zm10.61-1.333v.666h-3.709l.224-.666h3.486zm-4.722 0l.224.666h-3.712v-.666h3.488zm-5.572 0c0 .23-.032.454-.088.666h-2.249v-.666h2.337zm-4.231 0v.666H6.316v-.666H8.21zm-5.053 0v.666H1.263v-.666h1.895zm14.419-1.334l.22.667h-4.534v-.667h4.314zm6.423 0V9h-4.536l.229-.667H24zm-11.823 0c.117.206.208.43.265.667h-7.39v-.667h7.125zm-7.756 0V9H0v-.667h4.421zM17.133 7l.224.667h-4.094V7h3.87zM24 7v.667h-4.089L20.13 7H24zM10.093 7c.662 0 1.264.253 1.717.667H5.053V7h5.04zM4.42 7v.667H0V7h4.421z"></path></svg>`,
	"meituan": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path clip-rule="evenodd" d="M.507 19.883a.507.507 0 01-.489-.642L4.29 3.745a1.013 1.013 0 011.533-.578l5.622 3.687a1.013 1.013 0 001.11 0L18.2 3.165a1.013 1.013 0 011.532.58l4.25 15.497a.506.506 0 01-.49.64H18.07a6.297 6.297 0 001.53-4.115v-.177a6.09 6.09 0 00-1.513-4.017l-.697-3.495a.438.438 0 00-.694-.266L14.07 9.781a.748.748 0 01-.654.121 5.156 5.156 0 00-2.833 0 .746.746 0 01-.653-.121L7.302 7.81a.435.435 0 00-.688.269l-.675 3.652a5.36 5.36 0 00-1.539 3.76v.333c0 1.474.527 2.9 1.488 4.02l.032.038H.507z" fill="#29E154" fill-rule="evenodd"></path><path d="M9.213 16.843h1.52v-3.546h-1.29l-.23 3.546zm5.573 0h-1.52v-3.546h1.29l.23 3.546z"></path></svg>`,
	"baai": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path clip-rule="evenodd" d="M0 4.68L8.61 0l3.583 2.004 3.1-1.735L24 5.14v8.701l-3.582 2.004v3.469L12.038 24l-8.482-4.52v-3.847L0 13.9V4.68zm1.284 1.472v2.934l7.936 4.098-.032 1.419-7.904-4.08v2.658l10.043 5.303V11.77L1.284 6.152zm10.741 4.532l9.791-5.33-2.63-1.47-7.398 4.137-1.251-.736 7.366-4.12-2.61-1.46-9.806 5.34 6.538 3.64zM4.2 6.328l6.709-3.606L8.61 1.436l-6.714 3.61L4.2 6.327zm11.04 14.444l-2.618 1.465V11.94l6.512-3.642v10.298l-2.61 1.46v-8.241l-1.283.682v8.277zm-10.4-4.42l6.487 3.568v2.23L4.84 18.763v-2.41zm17.876-3.23v-6.83L20.418 7.58v6.829l2.298-1.286z"></path></svg>`,
	"anthropic": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M13.827 3.52h3.603L24 20h-3.603l-6.57-16.48zm-7.258 0h3.767L16.906 20h-3.674l-1.343-3.461H5.017l-1.344 3.46H0L6.57 3.522zm4.132 9.959L8.453 7.687 6.205 13.48H10.7z"></path></svg>`,
	"azureopenai": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path clip-rule="evenodd" d="M16.233 0c.713 0 1.345.551 1.572 1.329.227.778 1.555 5.59 1.555 5.59v9.562h-4.813L14.645 0h1.588z" fill="url(#lobe-icons-azure-ai-0-_R_0_)" fill-rule="evenodd"></path><path d="M23.298 7.47c0-.34-.275-.6-.6-.6h-2.835a3.617 3.617 0 00-3.614 3.615v5.996h3.436a3.617 3.617 0 003.613-3.614V7.47z" fill="url(#lobe-icons-azure-ai-1-_R_0_)"></path><path clip-rule="evenodd" d="M16.233 0a.982.982 0 00-.989.989l-.097 18.198A4.814 4.814 0 0110.334 24H1.6a.597.597 0 01-.567-.794l7-19.981A4.819 4.819 0 0112.57 0h3.679-.016z" fill="url(#lobe-icons-azure-ai-2-_R_0_)" fill-rule="evenodd"></path><defs><linearGradient gradientUnits="userSpaceOnUse" id="lobe-icons-azure-ai-0-_R_0_" x1="18.242" x2="14.191" y1="16.837" y2=".616"><stop stop-color="#712575"></stop><stop offset=".09" stop-color="#9A2884"></stop><stop offset=".18" stop-color="#BF2C92"></stop><stop offset=".27" stop-color="#DA2E9C"></stop><stop offset=".34" stop-color="#EB30A2"></stop><stop offset=".4" stop-color="#F131A5"></stop><stop offset=".5" stop-color="#EC30A3"></stop><stop offset=".61" stop-color="#DF2F9E"></stop><stop offset=".72" stop-color="#C92D96"></stop><stop offset=".83" stop-color="#AA2A8A"></stop><stop offset=".95" stop-color="#83267C"></stop><stop offset="1" stop-color="#712575"></stop></linearGradient><linearGradient gradientUnits="userSpaceOnUse" id="lobe-icons-azure-ai-1-_R_0_" x1="19.782" x2="19.782" y1=".34" y2="23.222"><stop stop-color="#DA7ED0"></stop><stop offset=".08" stop-color="#B17BD5"></stop><stop offset=".19" stop-color="#8778DB"></stop><stop offset=".3" stop-color="#6276E1"></stop><stop offset=".41" stop-color="#4574E5"></stop><stop offset=".54" stop-color="#2E72E8"></stop><stop offset=".67" stop-color="#1D71EB"></stop><stop offset=".81" stop-color="#1471EC"></stop><stop offset="1" stop-color="#1171ED"></stop></linearGradient><linearGradient gradientUnits="userSpaceOnUse" id="lobe-icons-azure-ai-2-_R_0_" x1="18.404" x2="3.236" y1=".859" y2="25.183"><stop stop-color="#DA7ED0"></stop><stop offset=".05" stop-color="#B77BD4"></stop><stop offset=".11" stop-color="#9079DA"></stop><stop offset=".18" stop-color="#6E77DF"></stop><stop offset=".25" stop-color="#5175E3"></stop><stop offset=".33" stop-color="#3973E7"></stop><stop offset=".42" stop-color="#2772E9"></stop><stop offset=".54" stop-color="#1A71EB"></stop><stop offset=".68" stop-color="#1371EC"></stop><stop offset="1" stop-color="#1171ED"></stop></linearGradient></defs></svg>`,
	"baseten": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M2.316 4.8h14.682v4.8H7.31a.302.302 0 00-.308.3v4.2c0 .171.14.3.308.3h9.688v4.8h-4.686a.302.302 0 00-.308.3v4.2c0 .171.141.3.308.3h4.378a.297.297 0 00.308-.3v-4.5h4.694a.302.302 0 00.308-.3v-4.2c0-.171-.14-.3-.308-.3h-4.694V9.6h4.694A.302.302 0 0022 9.3V5.1c0-.171-.14-.3-.308-.3h-4.694V.3c0-.171-.14-.3-.308-.3H2.316A.31.31 0 002 .3v4.2c0 .171.14.3.316.3z"></path></svg>`,
	"cerebras": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path clip-rule="evenodd" d="M14.121 2.701a9.299 9.299 0 000 18.598V22.7c-5.91 0-10.7-4.791-10.7-10.701S8.21 1.299 14.12 1.299V2.7zm4.752 3.677A7.353 7.353 0 109.42 17.643l-.901 1.074a8.754 8.754 0 01-1.08-12.334 8.755 8.755 0 0112.335-1.08l-.901 1.075zm-2.255.844a5.407 5.407 0 00-5.048 9.563l-.656 1.24a6.81 6.81 0 016.358-12.043l-.654 1.24zM14.12 8.539a3.46 3.46 0 100 6.922v1.402a4.863 4.863 0 010-9.726v1.402z" fill="#F15A29" fill-rule="evenodd"></path><path d="M15.407 10.836a2.24 2.24 0 00-.51-.409 1.084 1.084 0 00-.544-.152c-.255 0-.483.047-.684.14a1.58 1.58 0 00-.84.912c-.074.203-.11.416-.11.631 0 .218.036.43.11.631a1.594 1.594 0 00.84.913c.2.093.43.14.684.14.216 0 .417-.046.602-.135.188-.09.35-.225.475-.392l.928 1.006c-.14.14-.3.261-.482.363a3.367 3.367 0 01-1.083.38c-.17.026-.317.04-.44.04a3.315 3.315 0 01-1.182-.21 2.825 2.825 0 01-.961-.597 2.816 2.816 0 01-.644-.929 2.987 2.987 0 01-.238-1.21c0-.444.08-.847.238-1.21.15-.35.368-.666.643-.929.278-.261.605-.464.962-.596a3.315 3.315 0 011.182-.21c.355 0 .712.068 1.072.204.361.138.685.36.944.649l-.962.97z"></path></svg>`,
	"cloudflareaigateway": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M16.493 17.4c.135-.52.08-.983-.161-1.338-.215-.328-.592-.519-1.05-.519l-8.663-.109a.148.148 0 01-.135-.082c-.027-.054-.027-.109-.027-.163.027-.082.108-.164.189-.164l8.744-.11c1.05-.054 2.153-.9 2.556-1.937l.511-1.31c.027-.055.027-.11.027-.164C17.92 8.91 15.66 7 12.942 7c-2.503 0-4.628 1.638-5.381 3.903a2.432 2.432 0 00-1.803-.491c-1.21.109-2.153 1.092-2.287 2.32-.027.328 0 .628.054.9C1.56 13.688 0 15.326 0 17.319c0 .19.027.355.027.545 0 .082.08.137.161.137h15.983c.08 0 .188-.055.215-.164l.107-.437" fill="#F38020"></path><path d="M19.238 11.75h-.242c-.054 0-.108.054-.135.109l-.35 1.2c-.134.52-.08.983.162 1.338.215.328.592.518 1.05.518l1.855.11c.054 0 .108.027.135.082.027.054.027.109.027.163-.027.082-.108.164-.188.164l-1.91.11c-1.05.054-2.153.9-2.557 1.937l-.134.355c-.027.055.026.137.107.137h6.592c.081 0 .162-.055.162-.137.107-.41.188-.846.188-1.31-.027-2.62-2.153-4.777-4.762-4.777" fill="#FCAD32"></path></svg>`,
	"cloudflareworkersai": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path clip-rule="evenodd" d="M15.99 2.444h-2.135v4.69l2.134.006V2.444zM11.06 5.153l2.224 2.225L11.77 8.88 9.552 6.662l1.51-1.51zM6.845 9.455h4.696l-.007 2.133h-4.69V9.456zm2.71 4.928l2.222-2.224 1.505 1.514-2.218 2.217-1.51-1.509.001.002zm4.3 4.216v-4.696l2.134.007v4.69h-2.134zm4.928-2.706l-2.225-2.225 1.514-1.504 2.22 2.22-1.51 1.51h.001zM23 11.588h-4.696l.007-2.133H23v2.133zm-2.709-4.926l-2.223 2.223-1.504-1.513 2.22-2.22 1.507 1.51zM3.2 2.926V4.13H1.994v1.929H3.2v1.204h1.927V6.059h1.204V4.131H5.127V2.926H3.2zm0 18.835v-2.2H1v-1.927h2.2v-2.198h1.927v2.198h2.2v1.927h-2.2v2.2H3.2z" fill="#F38020" fill-rule="evenodd"></path></svg>`,
	"deepseek": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z" fill="#4D6BFE"></path></svg>`,
	"fireworks": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path clip-rule="evenodd" d="M14.8 5l-2.801 6.795L9.195 5H7.397l3.072 7.428a1.64 1.64 0 003.038.002L16.598 5H14.8zm1.196 10.352l5.124-5.244-.699-1.669-5.596 5.739a1.664 1.664 0 00-.343 1.807 1.642 1.642 0 001.516 1.012L16 17l8-.02-.699-1.669-7.303.041h-.002zM2.88 10.104l.699-1.669 5.596 5.739c.468.479.603 1.189.343 1.807a1.643 1.643 0 01-1.516 1.012l-8-.018-.002.002.699-1.669 7.303.042-5.122-5.246z" fill="#5019C5" fill-rule="evenodd"></path></svg>`,
	"google": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M23 12.245c0-.905-.075-1.565-.236-2.25h-10.54v4.083h6.186c-.124 1.014-.797 2.542-2.294 3.569l-.021.136 3.332 2.53.23.022C21.779 18.417 23 15.593 23 12.245z" fill="#4285F4"></path><path d="M12.225 23c3.03 0 5.574-.978 7.433-2.665l-3.542-2.688c-.948.648-2.22 1.1-3.891 1.1a6.745 6.745 0 01-6.386-4.572l-.132.011-3.465 2.628-.045.124C4.043 20.531 7.835 23 12.225 23z" fill="#34A853"></path><path d="M5.84 14.175A6.65 6.65 0 015.463 12c0-.758.138-1.491.361-2.175l-.006-.147-3.508-2.67-.115.054A10.831 10.831 0 001 12c0 1.772.436 3.447 1.197 4.938l3.642-2.763z" fill="#FBBC05"></path><path d="M12.225 5.253c2.108 0 3.529.892 4.34 1.638l3.167-3.031C17.787 2.088 15.255 1 12.225 1 7.834 1 4.043 3.469 2.197 7.062l3.63 2.763a6.77 6.77 0 016.398-4.572z" fill="#EB4335"></path></svg>`,
	"groq": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M12.036 2c-3.853-.035-7 3-7.036 6.781-.035 3.782 3.055 6.872 6.908 6.907h2.42v-2.566h-2.292c-2.407.028-4.38-1.866-4.408-4.23-.029-2.362 1.901-4.298 4.308-4.326h.1c2.407 0 4.358 1.915 4.365 4.278v6.305c0 2.342-1.944 4.25-4.323 4.279a4.375 4.375 0 01-3.033-1.252l-1.851 1.818A7 7 0 0012.029 22h.092c3.803-.056 6.858-3.083 6.879-6.816v-6.5C18.907 4.963 15.817 2 12.036 2z"></path></svg>`,
	"huggingface": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M2.25 11.535c0-3.407 1.847-6.554 4.844-8.258a9.822 9.822 0 019.687 0c2.997 1.704 4.844 4.851 4.844 8.258 0 5.266-4.337 9.535-9.687 9.535S2.25 16.8 2.25 11.535z" fill="#FF9D0B"></path><path d="M11.938 20.086c4.797 0 8.687-3.829 8.687-8.551 0-4.722-3.89-8.55-8.687-8.55-4.798 0-8.688 3.828-8.688 8.55 0 4.722 3.89 8.55 8.688 8.55z" fill="#FFD21E"></path><path d="M11.875 15.113c2.457 0 3.25-2.156 3.25-3.263 0-.576-.393-.394-1.023-.089-.582.283-1.365.675-2.224.675-1.798 0-3.25-1.693-3.25-.586 0 1.107.79 3.263 3.25 3.263h-.003z" fill="#FF323D"></path><path d="M14.76 9.21c.32.108.445.753.767.585.447-.233.707-.708.659-1.204a1.235 1.235 0 00-.879-1.059 1.262 1.262 0 00-1.33.394c-.322.384-.377.92-.14 1.36.153.283.638-.177.925-.079l-.002.003zm-5.887 0c-.32.108-.448.753-.768.585a1.226 1.226 0 01-.658-1.204c.048-.495.395-.913.878-1.059a1.262 1.262 0 011.33.394c.322.384.377.92.14 1.36-.152.283-.64-.177-.925-.079l.003.003zm1.12 5.34a2.166 2.166 0 011.325-1.106c.07-.02.144.06.219.171l.192.306c.069.1.139.175.209.175.074 0 .15-.074.223-.172l.205-.302c.08-.11.157-.188.234-.165.537.168.986.536 1.25 1.026.932-.724 1.275-1.905 1.275-2.633 0-.508-.306-.426-.81-.19l-.616.296c-.52.24-1.148.48-1.824.48-.676 0-1.302-.24-1.823-.48l-.589-.283c-.52-.248-.838-.342-.838.177 0 .703.32 1.831 1.187 2.56l.18.14z" fill="#3A3B45"></path><path d="M17.812 10.366a.806.806 0 00.813-.8c0-.441-.364-.8-.813-.8a.806.806 0 00-.812.8c0 .442.364.8.812.8zm-11.624 0a.806.806 0 00.812-.8c0-.441-.364-.8-.812-.8a.806.806 0 00-.813.8c0 .442.364.8.813.8zM4.515 13.073c-.405 0-.765.162-1.017.46a1.455 1.455 0 00-.333.925 1.801 1.801 0 00-.485-.074c-.387 0-.737.146-.985.409a1.41 1.41 0 00-.2 1.722 1.302 1.302 0 00-.447.694c-.06.222-.12.69.2 1.166a1.267 1.267 0 00-.093 1.236c.238.533.81.958 1.89 1.405l.24.096c.768.3 1.473.492 1.478.494.89.243 1.808.375 2.732.394 1.465 0 2.513-.443 3.115-1.314.93-1.342.842-2.575-.274-3.763l-.151-.154c-.692-.684-1.155-1.69-1.25-1.912-.195-.655-.71-1.383-1.562-1.383-.46.007-.889.233-1.15.605-.25-.31-.495-.553-.715-.694a1.87 1.87 0 00-.993-.312zm14.97 0c.405 0 .767.162 1.017.46.216.262.333.588.333.925.158-.047.322-.071.487-.074.388 0 .738.146.985.409a1.41 1.41 0 01.2 1.722c.22.178.377.422.445.694.06.222.12.69-.2 1.166.244.37.279.836.093 1.236-.238.533-.81.958-1.889 1.405l-.239.096c-.77.3-1.475.492-1.48.494-.89.243-1.808.375-2.732.394-1.465 0-2.513-.443-3.115-1.314-.93-1.342-.842-2.575.274-3.763l.151-.154c.695-.684 1.157-1.69 1.252-1.912.195-.655.708-1.383 1.56-1.383.46.007.889.233 1.15.605.25-.31.495-.553.718-.694.244-.162.523-.265.814-.3l.176-.012z" fill="#FF9D0B"></path><path d="M9.785 20.132c.688-.994.638-1.74-.305-2.667-.945-.928-1.495-2.288-1.495-2.288s-.205-.788-.672-.714c-.468.074-.81 1.25.17 1.971.977.721-.195 1.21-.573.534-.375-.677-1.405-2.416-1.94-2.751-.532-.332-.907-.148-.782.541.125.687 2.357 2.35 2.14 2.707-.218.362-.983-.42-.983-.42S2.953 14.9 2.43 15.46c-.52.558.398 1.026 1.7 1.803 1.308.778 1.41.985 1.225 1.28-.187.295-3.07-2.1-3.34-1.083-.27 1.011 2.943 1.304 2.745 2.006-.2.7-2.265-1.324-2.685-.537-.425.79 2.913 1.718 2.94 1.725 1.075.276 3.813.859 4.77-.522zm4.432 0c-.687-.994-.64-1.74.305-2.667.943-.928 1.493-2.288 1.493-2.288s.205-.788.675-.714c.465.074.807 1.25-.17 1.971-.98.721.195 1.21.57.534.377-.677 1.407-2.416 1.94-2.751.532-.332.91-.148.782.541-.125.687-2.355 2.35-2.137 2.707.215.362.98-.42.98-.42S21.05 14.9 21.57 15.46c.52.558-.395 1.026-1.7 1.803-1.308.778-1.408.985-1.225 1.28.187.295 3.07-2.1 3.34-1.083.27 1.011-2.94 1.304-2.743 2.006.2.7 2.263-1.324 2.685-.537.423.79-2.912 1.718-2.94 1.725-1.077.276-3.815.859-4.77-.522z" fill="#FFD21E"></path></svg>`,
	"kimiforcoding": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z" fill="#1783FF"></path><path d="M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z" fill="#000000"></path></svg>`,
	"minimax": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><defs><linearGradient id="lobe-icons-minimax-_R_0_" x1="0%" x2="100.182%" y1="50.057%" y2="50.057%"><stop offset="0%" stop-color="#E2167E"></stop><stop offset="100%" stop-color="#FE603C"></stop></linearGradient></defs><path d="M16.278 2c1.156 0 2.093.927 2.093 2.07v12.501a.74.74 0 00.744.709.74.74 0 00.743-.709V9.099a2.06 2.06 0 012.071-2.049A2.06 2.06 0 0124 9.1v6.561a.649.649 0 01-.652.645.649.649 0 01-.653-.645V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v7.472a2.037 2.037 0 01-2.048 2.026 2.037 2.037 0 01-2.048-2.026v-12.5a.785.785 0 00-.788-.753.785.785 0 00-.789.752l-.001 15.904A2.037 2.037 0 0113.441 22a2.037 2.037 0 01-2.048-2.026V18.04c0-.356.292-.645.652-.645.36 0 .652.289.652.645v1.934c0 .263.142.506.372.638.23.131.514.131.744 0a.734.734 0 00.372-.638V4.07c0-1.143.937-2.07 2.093-2.07zm-5.674 0c1.156 0 2.093.927 2.093 2.07v11.523a.648.648 0 01-.652.645.648.648 0 01-.652-.645V4.07a.785.785 0 00-.789-.78.785.785 0 00-.789.78v14.013a2.06 2.06 0 01-2.07 2.048 2.06 2.06 0 01-2.071-2.048V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v3.8a2.06 2.06 0 01-2.071 2.049A2.06 2.06 0 010 12.9v-1.378c0-.357.292-.646.652-.646.36 0 .653.29.653.646V12.9c0 .418.343.757.766.757s.766-.339.766-.757V9.099a2.06 2.06 0 012.07-2.048 2.06 2.06 0 012.071 2.048v8.984c0 .419.343.758.767.758.423 0 .766-.339.766-.758V4.07c0-1.143.937-2.07 2.093-2.07z" fill="url(#lobe-icons-minimax-_R_0_)" fill-rule="nonzero"></path></svg>`,
	"minimaxcn": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><defs><linearGradient id="lobe-icons-minimax-_R_0_" x1="0%" x2="100.182%" y1="50.057%" y2="50.057%"><stop offset="0%" stop-color="#E2167E"></stop><stop offset="100%" stop-color="#FE603C"></stop></linearGradient></defs><path d="M16.278 2c1.156 0 2.093.927 2.093 2.07v12.501a.74.74 0 00.744.709.74.74 0 00.743-.709V9.099a2.06 2.06 0 012.071-2.049A2.06 2.06 0 0124 9.1v6.561a.649.649 0 01-.652.645.649.649 0 01-.653-.645V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v7.472a2.037 2.037 0 01-2.048 2.026 2.037 2.037 0 01-2.048-2.026v-12.5a.785.785 0 00-.788-.753.785.785 0 00-.789.752l-.001 15.904A2.037 2.037 0 0113.441 22a2.037 2.037 0 01-2.048-2.026V18.04c0-.356.292-.645.652-.645.36 0 .652.289.652.645v1.934c0 .263.142.506.372.638.23.131.514.131.744 0a.734.734 0 00.372-.638V4.07c0-1.143.937-2.07 2.093-2.07zm-5.674 0c1.156 0 2.093.927 2.093 2.07v11.523a.648.648 0 01-.652.645.648.648 0 01-.652-.645V4.07a.785.785 0 00-.789-.78.785.785 0 00-.789.78v14.013a2.06 2.06 0 01-2.07 2.048 2.06 2.06 0 01-2.071-2.048V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v3.8a2.06 2.06 0 01-2.071 2.049A2.06 2.06 0 010 12.9v-1.378c0-.357.292-.646.652-.646.36 0 .653.29.653.646V12.9c0 .418.343.757.766.757s.766-.339.766-.757V9.099a2.06 2.06 0 012.07-2.048 2.06 2.06 0 012.071 2.048v8.984c0 .419.343.758.767.758.423 0 .766-.339.766-.758V4.07c0-1.143.937-2.07 2.093-2.07z" fill="url(#lobe-icons-minimax-_R_0_)" fill-rule="nonzero"></path></svg>`,
	"meta": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M6.897 4h-.024l-.031 2.615h.022c1.715 0 3.046 1.357 5.94 6.246l.175.297.012.02 1.62-2.438-.012-.019a48.763 48.763 0 00-1.098-1.716 28.01 28.01 0 00-1.175-1.629C10.413 4.932 8.812 4 6.896 4z" fill="url(#lobe-icons-meta-0-_R_0_)"></path><path d="M6.873 4C4.95 4.01 3.247 5.258 2.02 7.17a4.352 4.352 0 00-.01.017l2.254 1.231.011-.017c.718-1.083 1.61-1.774 2.568-1.785h.021L6.896 4h-.023z" fill="url(#lobe-icons-meta-1-_R_0_)"></path><path d="M2.019 7.17l-.011.017C1.2 8.447.598 9.995.274 11.664l-.005.022 2.534.6.004-.022c.27-1.467.786-2.828 1.456-3.845l.011-.017L2.02 7.17z" fill="url(#lobe-icons-meta-2-_R_0_)"></path><path d="M2.807 12.264l-2.533-.6-.005.022c-.177.918-.267 1.851-.269 2.786v.023l2.598.233v-.023a12.591 12.591 0 01.21-2.44z" fill="url(#lobe-icons-meta-3-_R_0_)"></path><path d="M2.677 15.537a5.462 5.462 0 01-.079-.813v-.022L0 14.468v.024a8.89 8.89 0 00.146 1.652l2.535-.585a4.106 4.106 0 01-.004-.022z" fill="url(#lobe-icons-meta-4-_R_0_)"></path><path d="M3.27 16.89c-.284-.31-.484-.756-.589-1.328l-.004-.021-2.535.585.004.021c.192 1.01.568 1.85 1.106 2.487l.014.017 2.018-1.745a2.106 2.106 0 01-.015-.016z" fill="url(#lobe-icons-meta-5-_R_0_)"></path><path d="M10.78 9.654c-1.528 2.35-2.454 3.825-2.454 3.825-2.035 3.2-2.739 3.917-3.871 3.917a1.545 1.545 0 01-1.186-.508l-2.017 1.744.014.017C2.01 19.518 3.058 20 4.356 20c1.963 0 3.374-.928 5.884-5.33l1.766-3.13a41.283 41.283 0 00-1.227-1.886z" fill="#0082FB"></path><path d="M13.502 5.946l-.016.016c-.4.43-.786.908-1.16 1.416.378.483.768 1.024 1.175 1.63.48-.743.928-1.345 1.367-1.807l.016-.016-1.382-1.24z" fill="url(#lobe-icons-meta-6-_R_0_)"></path><path d="M20.918 5.713C19.853 4.633 18.583 4 17.225 4c-1.432 0-2.637.787-3.723 1.944l-.016.016 1.382 1.24.016-.017c.715-.747 1.408-1.12 2.176-1.12.826 0 1.6.39 2.27 1.075l.015.016 1.589-1.425-.016-.016z" fill="#0082FB"></path><path d="M23.998 14.125c-.06-3.467-1.27-6.566-3.064-8.396l-.016-.016-1.588 1.424.015.016c1.35 1.392 2.277 3.98 2.361 6.971v.023h2.292v-.022z" fill="url(#lobe-icons-meta-7-_R_0_)"></path><path d="M23.998 14.15v-.023h-2.292v.022c.004.14.006.282.006.424 0 .815-.121 1.474-.368 1.95l-.011.022 1.708 1.782.013-.02c.62-.96.946-2.293.946-3.91 0-.083 0-.165-.002-.247z" fill="url(#lobe-icons-meta-8-_R_0_)"></path><path d="M21.344 16.52l-.011.02c-.214.402-.519.67-.917.787l.778 2.462a3.493 3.493 0 00.438-.182 3.558 3.558 0 001.366-1.218l.044-.065.012-.02-1.71-1.784z" fill="url(#lobe-icons-meta-9-_R_0_)"></path><path d="M19.92 17.393c-.262 0-.492-.039-.718-.14l-.798 2.522c.449.153.927.222 1.46.222.492 0 .943-.073 1.352-.215l-.78-2.462c-.167.05-.341.075-.517.073z" fill="url(#lobe-icons-meta-10-_R_0_)"></path><path d="M18.323 16.534l-.014-.017-1.836 1.914.016.017c.637.682 1.246 1.105 1.937 1.337l.797-2.52c-.291-.125-.573-.353-.9-.731z" fill="url(#lobe-icons-meta-11-_R_0_)"></path><path d="M18.309 16.515c-.55-.642-1.232-1.712-2.303-3.44l-1.396-2.336-.011-.02-1.62 2.438.012.02.989 1.668c.959 1.61 1.74 2.774 2.493 3.585l.016.016 1.834-1.914a2.353 2.353 0 01-.014-.017z" fill="url(#lobe-icons-meta-12-_R_0_)"></path><defs><linearGradient id="lobe-icons-meta-0-_R_0_" x1="75.897%" x2="26.312%" y1="89.199%" y2="12.194%"><stop offset=".06%" stop-color="#0867DF"></stop><stop offset="45.39%" stop-color="#0668E1"></stop><stop offset="85.91%" stop-color="#0064E0"></stop></linearGradient><linearGradient id="lobe-icons-meta-1-_R_0_" x1="21.67%" x2="97.068%" y1="75.874%" y2="23.985%"><stop offset="13.23%" stop-color="#0064DF"></stop><stop offset="99.88%" stop-color="#0064E0"></stop></linearGradient><linearGradient id="lobe-icons-meta-2-_R_0_" x1="38.263%" x2="60.895%" y1="89.127%" y2="16.131%"><stop offset="1.47%" stop-color="#0072EC"></stop><stop offset="68.81%" stop-color="#0064DF"></stop></linearGradient><linearGradient id="lobe-icons-meta-3-_R_0_" x1="47.032%" x2="52.15%" y1="90.19%" y2="15.745%"><stop offset="7.31%" stop-color="#007CF6"></stop><stop offset="99.43%" stop-color="#0072EC"></stop></linearGradient><linearGradient id="lobe-icons-meta-4-_R_0_" x1="52.155%" x2="47.591%" y1="58.301%" y2="37.004%"><stop offset="7.31%" stop-color="#007FF9"></stop><stop offset="100%" stop-color="#007CF6"></stop></linearGradient><linearGradient id="lobe-icons-meta-5-_R_0_" x1="37.689%" x2="61.961%" y1="12.502%" y2="63.624%"><stop offset="7.31%" stop-color="#007FF9"></stop><stop offset="100%" stop-color="#0082FB"></stop></linearGradient><linearGradient id="lobe-icons-meta-6-_R_0_" x1="34.808%" x2="62.313%" y1="68.859%" y2="23.174%"><stop offset="27.99%" stop-color="#007FF8"></stop><stop offset="91.41%" stop-color="#0082FB"></stop></linearGradient><linearGradient id="lobe-icons-meta-7-_R_0_" x1="43.762%" x2="57.602%" y1="6.235%" y2="98.514%"><stop offset="0%" stop-color="#0082FB"></stop><stop offset="99.95%" stop-color="#0081FA"></stop></linearGradient><linearGradient id="lobe-icons-meta-8-_R_0_" x1="60.055%" x2="39.88%" y1="4.661%" y2="69.077%"><stop offset="6.19%" stop-color="#0081FA"></stop><stop offset="100%" stop-color="#0080F9"></stop></linearGradient><linearGradient id="lobe-icons-meta-9-_R_0_" x1="30.282%" x2="61.081%" y1="59.32%" y2="33.244%"><stop offset="0%" stop-color="#027AF3"></stop><stop offset="100%" stop-color="#0080F9"></stop></linearGradient><linearGradient id="lobe-icons-meta-10-_R_0_" x1="20.433%" x2="82.112%" y1="50.001%" y2="50.001%"><stop offset="0%" stop-color="#0377EF"></stop><stop offset="99.94%" stop-color="#0279F1"></stop></linearGradient><linearGradient id="lobe-icons-meta-11-_R_0_" x1="40.303%" x2="72.394%" y1="35.298%" y2="57.811%"><stop offset=".19%" stop-color="#0471E9"></stop><stop offset="100%" stop-color="#0377EF"></stop></linearGradient><linearGradient id="lobe-icons-meta-12-_R_0_" x1="32.254%" x2="68.003%" y1="19.719%" y2="84.908%"><stop offset="27.65%" stop-color="#0867DF"></stop><stop offset="100%" stop-color="#0471E9"></stop></linearGradient></defs></svg>`,
	"mistral": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M3.428 3.4h3.429v3.428H3.428V3.4zm13.714 0h3.43v3.428h-3.43V3.4z" fill="gold"></path><path d="M3.428 6.828h6.857v3.429H3.429V6.828zm10.286 0h6.857v3.429h-6.857V6.828z" fill="#FFAF00"></path><path d="M3.428 10.258h17.144v3.428H3.428v-3.428z" fill="#FF8205"></path><path d="M3.428 13.686h3.429v3.428H3.428v-3.428zm6.858 0h3.429v3.428h-3.429v-3.428zm6.856 0h3.43v3.428h-3.43v-3.428z" fill="#FA500F"></path><path d="M0 17.114h10.286v3.429H0v-3.429zm13.714 0H24v3.429H13.714v-3.429z" fill="#E10500"></path></svg>`,
	"moonshot": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M1.052 16.916l9.539 2.552a21.007 21.007 0 00.06 2.033l5.956 1.593a11.997 11.997 0 01-5.586.865l-.18-.016-.044-.004-.084-.009-.094-.01a11.605 11.605 0 01-.157-.02l-.107-.014-.11-.016a11.962 11.962 0 01-.32-.051l-.042-.008-.075-.013-.107-.02-.07-.015-.093-.019-.075-.016-.095-.02-.097-.023-.094-.022-.068-.017-.088-.022-.09-.024-.095-.025-.082-.023-.109-.03-.062-.02-.084-.025-.093-.028-.105-.034-.058-.019-.08-.026-.09-.031-.066-.024a6.293 6.293 0 01-.044-.015l-.068-.025-.101-.037-.057-.022-.08-.03-.087-.035-.088-.035-.079-.032-.095-.04-.063-.028-.063-.027a5.655 5.655 0 01-.041-.018l-.066-.03-.103-.047-.052-.024-.096-.046-.062-.03-.084-.04-.086-.044-.093-.047-.052-.027-.103-.055-.057-.03-.058-.032a6.49 6.49 0 01-.046-.026l-.094-.053-.06-.034-.051-.03-.072-.041-.082-.05-.093-.056-.052-.032-.084-.053-.061-.039-.079-.05-.07-.047-.053-.035a7.785 7.785 0 01-.054-.036l-.044-.03-.044-.03a6.066 6.066 0 01-.04-.028l-.057-.04-.076-.054-.069-.05-.074-.054-.056-.042-.076-.057-.076-.059-.086-.067-.045-.035-.064-.052-.074-.06-.089-.073-.046-.039-.046-.039a7.516 7.516 0 01-.043-.037l-.045-.04-.061-.053-.07-.062-.068-.06-.062-.058-.067-.062-.053-.05-.088-.084a13.28 13.28 0 01-.099-.097l-.029-.028-.041-.042-.069-.07-.05-.051-.05-.053a6.457 6.457 0 01-.168-.179l-.08-.088-.062-.07-.071-.08-.042-.049-.053-.062-.058-.068-.046-.056a7.175 7.175 0 01-.027-.033l-.045-.055-.066-.082-.041-.052-.05-.064-.02-.025a11.99 11.99 0 01-1.44-2.402zm-1.02-5.794l11.353 3.037a20.468 20.468 0 00-.469 2.011l10.817 2.894a12.076 12.076 0 01-1.845 2.005L.657 15.923l-.016-.046-.035-.104a11.965 11.965 0 01-.05-.153l-.007-.023a11.896 11.896 0 01-.207-.741l-.03-.126-.018-.08-.021-.097-.018-.081-.018-.09-.017-.084-.018-.094c-.026-.141-.05-.283-.071-.426l-.017-.118-.011-.083-.013-.102a12.01 12.01 0 01-.019-.161l-.005-.047a12.12 12.12 0 01-.034-2.145zm1.593-5.15l11.948 3.196c-.368.605-.705 1.231-1.01 1.875l11.295 3.022c-.142.82-.368 1.612-.668 2.365l-11.55-3.09L.124 10.26l.015-.1.008-.049.01-.067.015-.087.018-.098c.026-.148.056-.295.088-.442l.028-.124.02-.085.024-.097c.022-.09.045-.18.07-.268l.028-.102.023-.083.03-.1.025-.082.03-.096.026-.082.031-.095a11.896 11.896 0 011.01-2.232zm4.442-4.4L17.352 4.59a20.77 20.77 0 00-1.688 1.721l7.823 2.093c.267.852.442 1.744.513 2.665L2.106 5.213l.045-.065.027-.04.04-.055.046-.065.055-.076.054-.072.064-.086.05-.065.057-.073.055-.07.06-.074.055-.069.065-.077.054-.066.066-.077.053-.06.072-.082.053-.06.067-.074.054-.058.073-.078.058-.06.063-.067.168-.17.1-.098.059-.056.076-.071a12.084 12.084 0 012.272-1.677zM12.017 0h.097l.082.001.069.001.054.002.068.002.046.001.076.003.047.002.06.003.054.002.087.005.105.007.144.011.088.007.044.004.077.008.082.008.047.005.102.012.05.006.108.014.081.01.042.006.065.01.207.032.07.012.065.011.14.026.092.018.11.022.046.01.075.016.041.01L14.7.3l.042.01.065.015.049.012.071.017.096.024.112.03.113.03.113.032.05.015.07.02.078.024.073.023.05.016.05.016.076.025.099.033.102.036.048.017.064.023.093.034.11.041.116.045.1.04.047.02.06.024.041.018.063.026.04.018.057.025.11.048.1.046.074.035.075.036.06.028.092.046.091.045.102.052.053.028.049.026.046.024.06.033.041.022.052.029.088.05.106.06.087.051.057.034.053.032.096.059.088.055.098.062.036.024.064.041.084.056.04.027.062.042.062.043.023.017c.054.037.108.075.161.114l.083.06.065.048.056.043.086.065.082.064.04.03.05.041.086.069.079.065.085.071c.712.6 1.353 1.283 1.909 2.031L7.222.994l.062-.027.065-.028.081-.034.086-.035c.113-.045.227-.09.341-.131l.096-.035.093-.033.084-.03.096-.031c.087-.03.176-.058.264-.085l.091-.027.086-.025.102-.03.085-.023.1-.026L9.04.37l.09-.023.091-.022.095-.022.09-.02.098-.021.091-.02.095-.018.092-.018.1-.018.091-.016.098-.017.092-.014.097-.015.092-.013.102-.013.091-.012.105-.012.09-.01.105-.01c.093-.01.186-.018.28-.024l.106-.008.09-.005.11-.006.093-.004.1-.004.097-.002.099-.002.197-.002z"></path></svg>`,
	"moonshotai": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M1.052 16.916l9.539 2.552a21.007 21.007 0 00.06 2.033l5.956 1.593a11.997 11.997 0 01-5.586.865l-.18-.016-.044-.004-.084-.009-.094-.01a11.605 11.605 0 01-.157-.02l-.107-.014-.11-.016a11.962 11.962 0 01-.32-.051l-.042-.008-.075-.013-.107-.02-.07-.015-.093-.019-.075-.016-.095-.02-.097-.023-.094-.022-.068-.017-.088-.022-.09-.024-.095-.025-.082-.023-.109-.03-.062-.02-.084-.025-.093-.028-.105-.034-.058-.019-.08-.026-.09-.031-.066-.024a6.293 6.293 0 01-.044-.015l-.068-.025-.101-.037-.057-.022-.08-.03-.087-.035-.088-.035-.079-.032-.095-.04-.063-.028-.063-.027a5.655 5.655 0 01-.041-.018l-.066-.03-.103-.047-.052-.024-.096-.046-.062-.03-.084-.04-.086-.044-.093-.047-.052-.027-.103-.055-.057-.03-.058-.032a6.49 6.49 0 01-.046-.026l-.094-.053-.06-.034-.051-.03-.072-.041-.082-.05-.093-.056-.052-.032-.084-.053-.061-.039-.079-.05-.07-.047-.053-.035a7.785 7.785 0 01-.054-.036l-.044-.03-.044-.03a6.066 6.066 0 01-.04-.028l-.057-.04-.076-.054-.069-.05-.074-.054-.056-.042-.076-.057-.076-.059-.086-.067-.045-.035-.064-.052-.074-.06-.089-.073-.046-.039-.046-.039a7.516 7.516 0 01-.043-.037l-.045-.04-.061-.053-.07-.062-.068-.06-.062-.058-.067-.062-.053-.05-.088-.084a13.28 13.28 0 01-.099-.097l-.029-.028-.041-.042-.069-.07-.05-.051-.05-.053a6.457 6.457 0 01-.168-.179l-.08-.088-.062-.07-.071-.08-.042-.049-.053-.062-.058-.068-.046-.056a7.175 7.175 0 01-.027-.033l-.045-.055-.066-.082-.041-.052-.05-.064-.02-.025a11.99 11.99 0 01-1.44-2.402zm-1.02-5.794l11.353 3.037a20.468 20.468 0 00-.469 2.011l10.817 2.894a12.076 12.076 0 01-1.845 2.005L.657 15.923l-.016-.046-.035-.104a11.965 11.965 0 01-.05-.153l-.007-.023a11.896 11.896 0 01-.207-.741l-.03-.126-.018-.08-.021-.097-.018-.081-.018-.09-.017-.084-.018-.094c-.026-.141-.05-.283-.071-.426l-.017-.118-.011-.083-.013-.102a12.01 12.01 0 01-.019-.161l-.005-.047a12.12 12.12 0 01-.034-2.145zm1.593-5.15l11.948 3.196c-.368.605-.705 1.231-1.01 1.875l11.295 3.022c-.142.82-.368 1.612-.668 2.365l-11.55-3.09L.124 10.26l.015-.1.008-.049.01-.067.015-.087.018-.098c.026-.148.056-.295.088-.442l.028-.124.02-.085.024-.097c.022-.09.045-.18.07-.268l.028-.102.023-.083.03-.1.025-.082.03-.096.026-.082.031-.095a11.896 11.896 0 011.01-2.232zm4.442-4.4L17.352 4.59a20.77 20.77 0 00-1.688 1.721l7.823 2.093c.267.852.442 1.744.513 2.665L2.106 5.213l.045-.065.027-.04.04-.055.046-.065.055-.076.054-.072.064-.086.05-.065.057-.073.055-.07.06-.074.055-.069.065-.077.054-.066.066-.077.053-.06.072-.082.053-.06.067-.074.054-.058.073-.078.058-.06.063-.067.168-.17.1-.098.059-.056.076-.071a12.084 12.084 0 012.272-1.677zM12.017 0h.097l.082.001.069.001.054.002.068.002.046.001.076.003.047.002.06.003.054.002.087.005.105.007.144.011.088.007.044.004.077.008.082.008.047.005.102.012.05.006.108.014.081.01.042.006.065.01.207.032.07.012.065.011.14.026.092.018.11.022.046.01.075.016.041.01L14.7.3l.042.01.065.015.049.012.071.017.096.024.112.03.113.03.113.032.05.015.07.02.078.024.073.023.05.016.05.016.076.025.099.033.102.036.048.017.064.023.093.034.11.041.116.045.1.04.047.02.06.024.041.018.063.026.04.018.057.025.11.048.1.046.074.035.075.036.06.028.092.046.091.045.102.052.053.028.049.026.046.024.06.033.041.022.052.029.088.05.106.06.087.051.057.034.053.032.096.059.088.055.098.062.036.024.064.041.084.056.04.027.062.042.062.043.023.017c.054.037.108.075.161.114l.083.06.065.048.056.043.086.065.082.064.04.03.05.041.086.069.079.065.085.071c.712.6 1.353 1.283 1.909 2.031L7.222.994l.062-.027.065-.028.081-.034.086-.035c.113-.045.227-.09.341-.131l.096-.035.093-.033.084-.03.096-.031c.087-.03.176-.058.264-.085l.091-.027.086-.025.102-.03.085-.023.1-.026L9.04.37l.09-.023.091-.022.095-.022.09-.02.098-.021.091-.02.095-.018.092-.018.1-.018.091-.016.098-.017.092-.014.097-.015.092-.013.102-.013.091-.012.105-.012.09-.01.105-.01c.093-.01.186-.018.28-.024l.106-.008.09-.005.11-.006.093-.004.1-.004.097-.002.099-.002.197-.002z"></path></svg>`,
	"moonshotaicn": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M1.052 16.916l9.539 2.552a21.007 21.007 0 00.06 2.033l5.956 1.593a11.997 11.997 0 01-5.586.865l-.18-.016-.044-.004-.084-.009-.094-.01a11.605 11.605 0 01-.157-.02l-.107-.014-.11-.016a11.962 11.962 0 01-.32-.051l-.042-.008-.075-.013-.107-.02-.07-.015-.093-.019-.075-.016-.095-.02-.097-.023-.094-.022-.068-.017-.088-.022-.09-.024-.095-.025-.082-.023-.109-.03-.062-.02-.084-.025-.093-.028-.105-.034-.058-.019-.08-.026-.09-.031-.066-.024a6.293 6.293 0 01-.044-.015l-.068-.025-.101-.037-.057-.022-.08-.03-.087-.035-.088-.035-.079-.032-.095-.04-.063-.028-.063-.027a5.655 5.655 0 01-.041-.018l-.066-.03-.103-.047-.052-.024-.096-.046-.062-.03-.084-.04-.086-.044-.093-.047-.052-.027-.103-.055-.057-.03-.058-.032a6.49 6.49 0 01-.046-.026l-.094-.053-.06-.034-.051-.03-.072-.041-.082-.05-.093-.056-.052-.032-.084-.053-.061-.039-.079-.05-.07-.047-.053-.035a7.785 7.785 0 01-.054-.036l-.044-.03-.044-.03a6.066 6.066 0 01-.04-.028l-.057-.04-.076-.054-.069-.05-.074-.054-.056-.042-.076-.057-.076-.059-.086-.067-.045-.035-.064-.052-.074-.06-.089-.073-.046-.039-.046-.039a7.516 7.516 0 01-.043-.037l-.045-.04-.061-.053-.07-.062-.068-.06-.062-.058-.067-.062-.053-.05-.088-.084a13.28 13.28 0 01-.099-.097l-.029-.028-.041-.042-.069-.07-.05-.051-.05-.053a6.457 6.457 0 01-.168-.179l-.08-.088-.062-.07-.071-.08-.042-.049-.053-.062-.058-.068-.046-.056a7.175 7.175 0 01-.027-.033l-.045-.055-.066-.082-.041-.052-.05-.064-.02-.025a11.99 11.99 0 01-1.44-2.402zm-1.02-5.794l11.353 3.037a20.468 20.468 0 00-.469 2.011l10.817 2.894a12.076 12.076 0 01-1.845 2.005L.657 15.923l-.016-.046-.035-.104a11.965 11.965 0 01-.05-.153l-.007-.023a11.896 11.896 0 01-.207-.741l-.03-.126-.018-.08-.021-.097-.018-.081-.018-.09-.017-.084-.018-.094c-.026-.141-.05-.283-.071-.426l-.017-.118-.011-.083-.013-.102a12.01 12.01 0 01-.019-.161l-.005-.047a12.12 12.12 0 01-.034-2.145zm1.593-5.15l11.948 3.196c-.368.605-.705 1.231-1.01 1.875l11.295 3.022c-.142.82-.368 1.612-.668 2.365l-11.55-3.09L.124 10.26l.015-.1.008-.049.01-.067.015-.087.018-.098c.026-.148.056-.295.088-.442l.028-.124.02-.085.024-.097c.022-.09.045-.18.07-.268l.028-.102.023-.083.03-.1.025-.082.03-.096.026-.082.031-.095a11.896 11.896 0 011.01-2.232zm4.442-4.4L17.352 4.59a20.77 20.77 0 00-1.688 1.721l7.823 2.093c.267.852.442 1.744.513 2.665L2.106 5.213l.045-.065.027-.04.04-.055.046-.065.055-.076.054-.072.064-.086.05-.065.057-.073.055-.07.06-.074.055-.069.065-.077.054-.066.066-.077.053-.06.072-.082.053-.06.067-.074.054-.058.073-.078.058-.06.063-.067.168-.17.1-.098.059-.056.076-.071a12.084 12.084 0 012.272-1.677zM12.017 0h.097l.082.001.069.001.054.002.068.002.046.001.076.003.047.002.06.003.054.002.087.005.105.007.144.011.088.007.044.004.077.008.082.008.047.005.102.012.05.006.108.014.081.01.042.006.065.01.207.032.07.012.065.011.14.026.092.018.11.022.046.01.075.016.041.01L14.7.3l.042.01.065.015.049.012.071.017.096.024.112.03.113.03.113.032.05.015.07.02.078.024.073.023.05.016.05.016.076.025.099.033.102.036.048.017.064.023.093.034.11.041.116.045.1.04.047.02.06.024.041.018.063.026.04.018.057.025.11.048.1.046.074.035.075.036.06.028.092.046.091.045.102.052.053.028.049.026.046.024.06.033.041.022.052.029.088.05.106.06.087.051.057.034.053.032.096.059.088.055.098.062.036.024.064.041.084.056.04.027.062.042.062.043.023.017c.054.037.108.075.161.114l.083.06.065.048.056.043.086.065.082.064.04.03.05.041.086.069.079.065.085.071c.712.6 1.353 1.283 1.909 2.031L7.222.994l.062-.027.065-.028.081-.034.086-.035c.113-.045.227-.09.341-.131l.096-.035.093-.033.084-.03.096-.031c.087-.03.176-.058.264-.085l.091-.027.086-.025.102-.03.085-.023.1-.026L9.04.37l.09-.023.091-.022.095-.022.09-.02.098-.021.091-.02.095-.018.092-.018.1-.018.091-.016.098-.017.092-.014.097-.015.092-.013.102-.013.091-.012.105-.012.09-.01.105-.01c.093-.01.186-.018.28-.024l.106-.008.09-.005.11-.006.093-.004.1-.004.097-.002.099-.002.197-.002z"></path></svg>`,
	"moonshotcn": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M1.052 16.916l9.539 2.552a21.007 21.007 0 00.06 2.033l5.956 1.593a11.997 11.997 0 01-5.586.865l-.18-.016-.044-.004-.084-.009-.094-.01a11.605 11.605 0 01-.157-.02l-.107-.014-.11-.016a11.962 11.962 0 01-.32-.051l-.042-.008-.075-.013-.107-.02-.07-.015-.093-.019-.075-.016-.095-.02-.097-.023-.094-.022-.068-.017-.088-.022-.09-.024-.095-.025-.082-.023-.109-.03-.062-.02-.084-.025-.093-.028-.105-.034-.058-.019-.08-.026-.09-.031-.066-.024a6.293 6.293 0 01-.044-.015l-.068-.025-.101-.037-.057-.022-.08-.03-.087-.035-.088-.035-.079-.032-.095-.04-.063-.028-.063-.027a5.655 5.655 0 01-.041-.018l-.066-.03-.103-.047-.052-.024-.096-.046-.062-.03-.084-.04-.086-.044-.093-.047-.052-.027-.103-.055-.057-.03-.058-.032a6.49 6.49 0 01-.046-.026l-.094-.053-.06-.034-.051-.03-.072-.041-.082-.05-.093-.056-.052-.032-.084-.053-.061-.039-.079-.05-.07-.047-.053-.035a7.785 7.785 0 01-.054-.036l-.044-.03-.044-.03a6.066 6.066 0 01-.04-.028l-.057-.04-.076-.054-.069-.05-.074-.054-.056-.042-.076-.057-.076-.059-.086-.067-.045-.035-.064-.052-.074-.06-.089-.073-.046-.039-.046-.039a7.516 7.516 0 01-.043-.037l-.045-.04-.061-.053-.07-.062-.068-.06-.062-.058-.067-.062-.053-.05-.088-.084a13.28 13.28 0 01-.099-.097l-.029-.028-.041-.042-.069-.07-.05-.051-.05-.053a6.457 6.457 0 01-.168-.179l-.08-.088-.062-.07-.071-.08-.042-.049-.053-.062-.058-.068-.046-.056a7.175 7.175 0 01-.027-.033l-.045-.055-.066-.082-.041-.052-.05-.064-.02-.025a11.99 11.99 0 01-1.44-2.402zm-1.02-5.794l11.353 3.037a20.468 20.468 0 00-.469 2.011l10.817 2.894a12.076 12.076 0 01-1.845 2.005L.657 15.923l-.016-.046-.035-.104a11.965 11.965 0 01-.05-.153l-.007-.023a11.896 11.896 0 01-.207-.741l-.03-.126-.018-.08-.021-.097-.018-.081-.018-.09-.017-.084-.018-.094c-.026-.141-.05-.283-.071-.426l-.017-.118-.011-.083-.013-.102a12.01 12.01 0 01-.019-.161l-.005-.047a12.12 12.12 0 01-.034-2.145zm1.593-5.15l11.948 3.196c-.368.605-.705 1.231-1.01 1.875l11.295 3.022c-.142.82-.368 1.612-.668 2.365l-11.55-3.09L.124 10.26l.015-.1.008-.049.01-.067.015-.087.018-.098c.026-.148.056-.295.088-.442l.028-.124.02-.085.024-.097c.022-.09.045-.18.07-.268l.028-.102.023-.083.03-.1.025-.082.03-.096.026-.082.031-.095a11.896 11.896 0 011.01-2.232zm4.442-4.4L17.352 4.59a20.77 20.77 0 00-1.688 1.721l7.823 2.093c.267.852.442 1.744.513 2.665L2.106 5.213l.045-.065.027-.04.04-.055.046-.065.055-.076.054-.072.064-.086.05-.065.057-.073.055-.07.06-.074.055-.069.065-.077.054-.066.066-.077.053-.06.072-.082.053-.06.067-.074.054-.058.073-.078.058-.06.063-.067.168-.17.1-.098.059-.056.076-.071a12.084 12.084 0 012.272-1.677zM12.017 0h.097l.082.001.069.001.054.002.068.002.046.001.076.003.047.002.06.003.054.002.087.005.105.007.144.011.088.007.044.004.077.008.082.008.047.005.102.012.05.006.108.014.081.01.042.006.065.01.207.032.07.012.065.011.14.026.092.018.11.022.046.01.075.016.041.01L14.7.3l.042.01.065.015.049.012.071.017.096.024.112.03.113.03.113.032.05.015.07.02.078.024.073.023.05.016.05.016.076.025.099.033.102.036.048.017.064.023.093.034.11.041.116.045.1.04.047.02.06.024.041.018.063.026.04.018.057.025.11.048.1.046.074.035.075.036.06.028.092.046.091.045.102.052.053.028.049.026.046.024.06.033.041.022.052.029.088.05.106.06.087.051.057.034.053.032.096.059.088.055.098.062.036.024.064.041.084.056.04.027.062.042.062.043.023.017c.054.037.108.075.161.114l.083.06.065.048.056.043.086.065.082.064.04.03.05.041.086.069.079.065.085.071c.712.6 1.353 1.283 1.909 2.031L7.222.994l.062-.027.065-.028.081-.034.086-.035c.113-.045.227-.09.341-.131l.096-.035.093-.033.084-.03.096-.031c.087-.03.176-.058.264-.085l.091-.027.086-.025.102-.03.085-.023.1-.026L9.04.37l.09-.023.091-.022.095-.022.09-.02.098-.021.091-.02.095-.018.092-.018.1-.018.091-.016.098-.017.092-.014.097-.015.092-.013.102-.013.091-.012.105-.012.09-.01.105-.01c.093-.01.186-.018.28-.024l.106-.008.09-.005.11-.006.093-.004.1-.004.097-.002.099-.002.197-.002z"></path></svg>`,
	"nvidia": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M10.212 8.976V7.62c.127-.01.256-.017.388-.021 3.596-.117 5.957 3.184 5.957 3.184s-2.548 3.647-5.282 3.647a3.227 3.227 0 01-1.063-.175v-4.109c1.4.174 1.681.812 2.523 2.258l1.873-1.627a4.905 4.905 0 00-3.67-1.846 6.594 6.594 0 00-.729.044m0-4.476v2.025c.13-.01.259-.019.388-.024 5.002-.174 8.261 4.226 8.261 4.226s-3.743 4.69-7.643 4.69c-.338 0-.675-.031-1.007-.092v1.25c.278.038.558.057.838.057 3.629 0 6.253-1.91 8.794-4.169.421.347 2.146 1.193 2.501 1.564-2.416 2.083-8.048 3.763-11.24 3.763-.308 0-.603-.02-.894-.048V19.5H24v-15H10.21zm0 9.756v1.068c-3.356-.616-4.287-4.21-4.287-4.21a7.173 7.173 0 014.287-2.138v1.172h-.005a3.182 3.182 0 00-2.502 1.178s.615 2.276 2.507 2.931m-5.961-3.3c1.436-1.935 3.604-3.148 5.961-3.336V6.523C5.81 6.887 2 10.723 2 10.723s2.158 6.427 8.21 7.015v-1.166C5.77 16 4.25 10.958 4.25 10.958h-.002z" fill="#74B71B" fill-rule="nonzero"></path></svg>`,
	"ollama": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M7.905 1.09c.216.085.411.225.588.41.295.306.544.744.734 1.263.191.522.315 1.1.362 1.68a5.054 5.054 0 012.049-.636l.051-.004c.87-.07 1.73.087 2.48.474.101.053.2.11.297.17.05-.569.172-1.134.36-1.644.19-.52.439-.957.733-1.264a1.67 1.67 0 01.589-.41c.257-.1.53-.118.796-.042.401.114.745.368 1.016.737.248.337.434.769.561 1.287.23.934.27 2.163.115 3.645l.053.04.026.019c.757.576 1.284 1.397 1.563 2.35.435 1.487.216 3.155-.534 4.088l-.018.021.002.003c.417.762.67 1.567.724 2.4l.002.03c.064 1.065-.2 2.137-.814 3.19l-.007.01.01.024c.472 1.157.62 2.322.438 3.486l-.006.039a.651.651 0 01-.747.536.648.648 0 01-.54-.742c.167-1.033.01-2.069-.48-3.123a.643.643 0 01.04-.617l.004-.006c.604-.924.854-1.83.8-2.72-.046-.779-.325-1.544-.8-2.273a.644.644 0 01.18-.886l.009-.006c.243-.159.467-.565.58-1.12a4.229 4.229 0 00-.095-1.974c-.205-.7-.58-1.284-1.105-1.683-.595-.454-1.383-.673-2.38-.61a.653.653 0 01-.632-.371c-.314-.665-.772-1.141-1.343-1.436a3.288 3.288 0 00-1.772-.332c-1.245.099-2.343.801-2.67 1.686a.652.652 0 01-.61.425c-1.067.002-1.893.252-2.497.703-.522.39-.878.935-1.066 1.588a4.07 4.07 0 00-.068 1.886c.112.558.331 1.02.582 1.269l.008.007c.212.207.257.53.109.785-.36.622-.629 1.549-.673 2.44-.05 1.018.186 1.902.719 2.536l.016.019a.643.643 0 01.095.69c-.576 1.236-.753 2.252-.562 3.052a.652.652 0 01-1.269.298c-.243-1.018-.078-2.184.473-3.498l.014-.035-.008-.012a4.339 4.339 0 01-.598-1.309l-.005-.019a5.764 5.764 0 01-.177-1.785c.044-.91.278-1.842.622-2.59l.012-.026-.002-.002c-.293-.418-.51-.953-.63-1.545l-.005-.024a5.352 5.352 0 01.093-2.49c.262-.915.777-1.701 1.536-2.269.06-.045.123-.09.186-.132-.159-1.493-.119-2.73.112-3.67.127-.518.314-.95.562-1.287.27-.368.614-.622 1.015-.737.266-.076.54-.059.797.042zm4.116 9.09c.936 0 1.8.313 2.446.855.63.527 1.005 1.235 1.005 1.94 0 .888-.406 1.58-1.133 2.022-.62.375-1.451.557-2.403.557-1.009 0-1.871-.259-2.493-.734-.617-.47-.963-1.13-.963-1.845 0-.707.398-1.417 1.056-1.946.668-.537 1.55-.849 2.485-.849zm0 .896a3.07 3.07 0 00-1.916.65c-.461.37-.722.835-.722 1.25 0 .428.21.829.61 1.134.455.347 1.124.548 1.943.548.799 0 1.473-.147 1.932-.426.463-.28.7-.686.7-1.257 0-.423-.246-.89-.683-1.256-.484-.405-1.14-.643-1.864-.643zm.662 1.21l.004.004c.12.151.095.37-.056.49l-.292.23v.446a.375.375 0 01-.376.373.375.375 0 01-.376-.373v-.46l-.271-.218a.347.347 0 01-.052-.49.353.353 0 01.494-.051l.215.172.22-.174a.353.353 0 01.49.051zm-5.04-1.919c.478 0 .867.39.867.871a.87.87 0 01-.868.871.87.87 0 01-.867-.87.87.87 0 01.867-.872zm8.706 0c.48 0 .868.39.868.871a.87.87 0 01-.868.871.87.87 0 01-.867-.87.87.87 0 01.867-.872zM7.44 2.3l-.003.002a.659.659 0 00-.285.238l-.005.006c-.138.189-.258.467-.348.832-.17.692-.216 1.631-.124 2.782.43-.128.899-.208 1.404-.237l.01-.001.019-.034c.046-.082.095-.161.148-.239.123-.771.022-1.692-.253-2.444-.134-.364-.297-.65-.453-.813a.628.628 0 00-.107-.09L7.44 2.3zm9.174.04l-.002.001a.628.628 0 00-.107.09c-.156.163-.32.45-.453.814-.29.794-.387 1.776-.23 2.572l.058.097.008.014h.03a5.184 5.184 0 011.466.212c.086-1.124.038-2.043-.128-2.722-.09-.365-.21-.643-.349-.832l-.004-.006a.659.659 0 00-.285-.239h-.004z"></path></svg>`,
	"openai": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z"></path></svg>`,
	"openrouter": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M18.654 3.87a5.087 5.087 0 110 10.174L23.7 19.09c.64.641.187 1.737-.72 1.737H8.48a8.479 8.479 0 010-16.958h10.175zM8.479 7.26a5.087 5.087 0 100 10.176 5.087 5.087 0 000-10.175z" fill="#7624f4"></path></svg>`,
	"qwen": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M12.604 1.34c.393.69.784 1.382 1.174 2.075a.18.18 0 00.157.091h5.552c.174 0 .322.11.446.327l1.454 2.57c.19.337.24.478.024.837-.26.43-.513.864-.76 1.3l-.367.658c-.106.196-.223.28-.04.512l2.652 4.637c.172.301.111.494-.043.77-.437.785-.882 1.564-1.335 2.34-.159.272-.352.375-.68.37-.777-.016-1.552-.01-2.327.016a.099.099 0 00-.081.05 575.097 575.097 0 01-2.705 4.74c-.169.293-.38.363-.725.364-.997.003-2.002.004-3.017.002a.537.537 0 01-.465-.271l-1.335-2.323a.09.09 0 00-.083-.049H4.982c-.285.03-.553-.001-.805-.092l-1.603-2.77a.543.543 0 01-.002-.54l1.207-2.12a.198.198 0 000-.197 550.951 550.951 0 01-1.875-3.272l-.79-1.395c-.16-.31-.173-.496.095-.965.465-.813.927-1.625 1.387-2.436.132-.234.304-.334.584-.335a338.3 338.3 0 012.589-.001.124.124 0 00.107-.063l2.806-4.895a.488.488 0 01.422-.246c.524-.001 1.053 0 1.583-.006L11.704 1c.341-.003.724.032.9.34zm-3.432.403a.06.06 0 00-.052.03L6.254 6.788a.157.157 0 01-.135.078H3.253c-.056 0-.07.025-.041.074l5.81 10.156c.025.042.013.062-.034.063l-2.795.015a.218.218 0 00-.2.116l-1.32 2.31c-.044.078-.021.118.068.118l5.716.008c.046 0 .08.02.104.061l1.403 2.454c.046.081.092.082.139 0l5.006-8.76.783-1.382a.055.055 0 01.096 0l1.424 2.53a.122.122 0 00.107.062l2.763-.02a.04.04 0 00.035-.02.041.041 0 000-.04l-2.9-5.086a.108.108 0 010-.113l.293-.507 1.12-1.977c.024-.041.012-.062-.035-.062H9.2c-.059 0-.073-.026-.043-.077l1.434-2.505a.107.107 0 000-.114L9.225 1.774a.06.06 0 00-.053-.031zm6.29 8.02c.046 0 .058.02.034.06l-.832 1.465-2.613 4.585a.056.056 0 01-.05.029.058.058 0 01-.05-.029L8.498 9.841c-.02-.034-.01-.052.028-.054l.216-.012 6.722-.012z" fill="url(#lobe-icons-qwen-_R_0_)" fill-rule="nonzero"></path><defs><linearGradient id="lobe-icons-qwen-_R_0_" x1="0%" x2="100%" y1="0%" y2="0%"><stop offset="0%" stop-color="#6336E7" stop-opacity=".84"></stop><stop offset="100%" stop-color="#6F69F7" stop-opacity=".84"></stop></linearGradient></defs></svg>`,
	"qwentokenplan": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M12.604 1.34c.393.69.784 1.382 1.174 2.075a.18.18 0 00.157.091h5.552c.174 0 .322.11.446.327l1.454 2.57c.19.337.24.478.024.837-.26.43-.513.864-.76 1.3l-.367.658c-.106.196-.223.28-.04.512l2.652 4.637c.172.301.111.494-.043.77-.437.785-.882 1.564-1.335 2.34-.159.272-.352.375-.68.37-.777-.016-1.552-.01-2.327.016a.099.099 0 00-.081.05 575.097 575.097 0 01-2.705 4.74c-.169.293-.38.363-.725.364-.997.003-2.002.004-3.017.002a.537.537 0 01-.465-.271l-1.335-2.323a.09.09 0 00-.083-.049H4.982c-.285.03-.553-.001-.805-.092l-1.603-2.77a.543.543 0 01-.002-.54l1.207-2.12a.198.198 0 000-.197 550.951 550.951 0 01-1.875-3.272l-.79-1.395c-.16-.31-.173-.496.095-.965.465-.813.927-1.625 1.387-2.436.132-.234.304-.334.584-.335a338.3 338.3 0 012.589-.001.124.124 0 00.107-.063l2.806-4.895a.488.488 0 01.422-.246c.524-.001 1.053 0 1.583-.006L11.704 1c.341-.003.724.032.9.34zm-3.432.403a.06.06 0 00-.052.03L6.254 6.788a.157.157 0 01-.135.078H3.253c-.056 0-.07.025-.041.074l5.81 10.156c.025.042.013.062-.034.063l-2.795.015a.218.218 0 00-.2.116l-1.32 2.31c-.044.078-.021.118.068.118l5.716.008c.046 0 .08.02.104.061l1.403 2.454c.046.081.092.082.139 0l5.006-8.76.783-1.382a.055.055 0 01.096 0l1.424 2.53a.122.122 0 00.107.062l2.763-.02a.04.04 0 00.035-.02.041.041 0 000-.04l-2.9-5.086a.108.108 0 010-.113l.293-.507 1.12-1.977c.024-.041.012-.062-.035-.062H9.2c-.059 0-.073-.026-.043-.077l1.434-2.505a.107.107 0 000-.114L9.225 1.774a.06.06 0 00-.053-.031zm6.29 8.02c.046 0 .058.02.034.06l-.832 1.465-2.613 4.585a.056.056 0 01-.05.029.058.058 0 01-.05-.029L8.498 9.841c-.02-.034-.01-.052.028-.054l.216-.012 6.722-.012z" fill="url(#lobe-icons-qwen-_R_0_)" fill-rule="nonzero"></path><defs><linearGradient id="lobe-icons-qwen-_R_0_" x1="0%" x2="100%" y1="0%" y2="0%"><stop offset="0%" stop-color="#6336E7" stop-opacity=".84"></stop><stop offset="100%" stop-color="#6F69F7" stop-opacity=".84"></stop></linearGradient></defs></svg>`,
	"qwentokenplancn": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M12.604 1.34c.393.69.784 1.382 1.174 2.075a.18.18 0 00.157.091h5.552c.174 0 .322.11.446.327l1.454 2.57c.19.337.24.478.024.837-.26.43-.513.864-.76 1.3l-.367.658c-.106.196-.223.28-.04.512l2.652 4.637c.172.301.111.494-.043.77-.437.785-.882 1.564-1.335 2.34-.159.272-.352.375-.68.37-.777-.016-1.552-.01-2.327.016a.099.099 0 00-.081.05 575.097 575.097 0 01-2.705 4.74c-.169.293-.38.363-.725.364-.997.003-2.002.004-3.017.002a.537.537 0 01-.465-.271l-1.335-2.323a.09.09 0 00-.083-.049H4.982c-.285.03-.553-.001-.805-.092l-1.603-2.77a.543.543 0 01-.002-.54l1.207-2.12a.198.198 0 000-.197 550.951 550.951 0 01-1.875-3.272l-.79-1.395c-.16-.31-.173-.496.095-.965.465-.813.927-1.625 1.387-2.436.132-.234.304-.334.584-.335a338.3 338.3 0 012.589-.001.124.124 0 00.107-.063l2.806-4.895a.488.488 0 01.422-.246c.524-.001 1.053 0 1.583-.006L11.704 1c.341-.003.724.032.9.34zm-3.432.403a.06.06 0 00-.052.03L6.254 6.788a.157.157 0 01-.135.078H3.253c-.056 0-.07.025-.041.074l5.81 10.156c.025.042.013.062-.034.063l-2.795.015a.218.218 0 00-.2.116l-1.32 2.31c-.044.078-.021.118.068.118l5.716.008c.046 0 .08.02.104.061l1.403 2.454c.046.081.092.082.139 0l5.006-8.76.783-1.382a.055.055 0 01.096 0l1.424 2.53a.122.122 0 00.107.062l2.763-.02a.04.04 0 00.035-.02.041.041 0 000-.04l-2.9-5.086a.108.108 0 010-.113l.293-.507 1.12-1.977c.024-.041.012-.062-.035-.062H9.2c-.059 0-.073-.026-.043-.077l1.434-2.505a.107.107 0 000-.114L9.225 1.774a.06.06 0 00-.053-.031zm6.29 8.02c.046 0 .058.02.034.06l-.832 1.465-2.613 4.585a.056.056 0 01-.05.029.058.058 0 01-.05-.029L8.498 9.841c-.02-.034-.01-.052.028-.054l.216-.012 6.722-.012z" fill="url(#lobe-icons-qwen-_R_0_)" fill-rule="nonzero"></path><defs><linearGradient id="lobe-icons-qwen-_R_0_" x1="0%" x2="100%" y1="0%" y2="0%"><stop offset="0%" stop-color="#6336E7" stop-opacity=".84"></stop><stop offset="100%" stop-color="#6F69F7" stop-opacity=".84"></stop></linearGradient></defs></svg>`,
	"qwentokenplanindividual": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M12.604 1.34c.393.69.784 1.382 1.174 2.075a.18.18 0 00.157.091h5.552c.174 0 .322.11.446.327l1.454 2.57c.19.337.24.478.024.837-.26.43-.513.864-.76 1.3l-.367.658c-.106.196-.223.28-.04.512l2.652 4.637c.172.301.111.494-.043.77-.437.785-.882 1.564-1.335 2.34-.159.272-.352.375-.68.37-.777-.016-1.552-.01-2.327.016a.099.099 0 00-.081.05 575.097 575.097 0 01-2.705 4.74c-.169.293-.38.363-.725.364-.997.003-2.002.004-3.017.002a.537.537 0 01-.465-.271l-1.335-2.323a.09.09 0 00-.083-.049H4.982c-.285.03-.553-.001-.805-.092l-1.603-2.77a.543.543 0 01-.002-.54l1.207-2.12a.198.198 0 000-.197 550.951 550.951 0 01-1.875-3.272l-.79-1.395c-.16-.31-.173-.496.095-.965.465-.813.927-1.625 1.387-2.436.132-.234.304-.334.584-.335a338.3 338.3 0 012.589-.001.124.124 0 00.107-.063l2.806-4.895a.488.488 0 01.422-.246c.524-.001 1.053 0 1.583-.006L11.704 1c.341-.003.724.032.9.34zm-3.432.403a.06.06 0 00-.052.03L6.254 6.788a.157.157 0 01-.135.078H3.253c-.056 0-.07.025-.041.074l5.81 10.156c.025.042.013.062-.034.063l-2.795.015a.218.218 0 00-.2.116l-1.32 2.31c-.044.078-.021.118.068.118l5.716.008c.046 0 .08.02.104.061l1.403 2.454c.046.081.092.082.139 0l5.006-8.76.783-1.382a.055.055 0 01.096 0l1.424 2.53a.122.122 0 00.107.062l2.763-.02a.04.04 0 00.035-.02.041.041 0 000-.04l-2.9-5.086a.108.108 0 010-.113l.293-.507 1.12-1.977c.024-.041.012-.062-.035-.062H9.2c-.059 0-.073-.026-.043-.077l1.434-2.505a.107.107 0 000-.114L9.225 1.774a.06.06 0 00-.053-.031zm6.29 8.02c.046 0 .058.02.034.06l-.832 1.465-2.613 4.585a.056.056 0 01-.05.029.058.058 0 01-.05-.029L8.498 9.841c-.02-.034-.01-.052.028-.054l.216-.012 6.722-.012z" fill="url(#lobe-icons-qwen-_R_0_)" fill-rule="nonzero"></path><defs><linearGradient id="lobe-icons-qwen-_R_0_" x1="0%" x2="100%" y1="0%" y2="0%"><stop offset="0%" stop-color="#6336E7" stop-opacity=".84"></stop><stop offset="100%" stop-color="#6F69F7" stop-opacity=".84"></stop></linearGradient></defs></svg>`,
	"siliconflow": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path clip-rule="evenodd" d="M22.956 6.521H12.522c-.577 0-1.044.468-1.044 1.044v3.13c0 .577-.466 1.044-1.043 1.044H1.044c-.577 0-1.044.467-1.044 1.044v4.174C0 17.533.467 18 1.044 18h10.434c.577 0 1.044-.467 1.044-1.043v-3.13c0-.578.466-1.044 1.043-1.044h9.391c.577 0 1.044-.467 1.044-1.044V7.565c0-.576-.467-1.044-1.044-1.044z" fill="#6E29F6" fill-rule="evenodd"></path></svg>`,
	"together": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M23.197 4.503A6 6 0 0015 2.307a5.973 5.973 0 00-2.995 4.933l5.996.008v.515h-5.996c.039.937.298 1.87.8 2.74a6 6 0 1010.39-6z" fill="#EF2CC1"></path><path d="M.805 4.5A6 6 0 003 12.697a5.972 5.972 0 005.77.127L5.779 7.627l.446-.257 2.997 5.192A6 6 0 10.804 4.5z" fill="#CAAEF5"></path><path d="M12 23.894a6 6 0 005.999-6c0-2.13-1.1-3.996-2.775-5.06l-3.005 5.189-.444-.258 2.997-5.192A6 6 0 1012 23.894z" fill="#FC4C02"></path></svg>`,
	"vercelaigateway": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M12 0l12 20.785H0L12 0z"></path></svg>`,
	"spacexai": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M6.469 8.776L16.512 23h-4.464L2.005 8.776H6.47zm-.004 7.9l2.233 3.164L6.467 23H2l4.465-6.324zM22 2.582V23h-3.659V7.764L22 2.582zM22 1l-9.952 14.095-2.233-3.163L17.533 1H22z"></path></svg>`,
	"xai": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M6.469 8.776L16.512 23h-4.464L2.005 8.776H6.47zm-.004 7.9l2.233 3.164L6.467 23H2l4.465-6.324zM22 2.582V23h-3.659V7.764L22 2.582zM22 1l-9.952 14.095-2.233-3.163L17.533 1H22z"></path></svg>`,
	"xiaomi": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M.958 15.936a.459.459 0 01.459.44v2.729a.46.46 0 01-.918 0v-2.729a.459.459 0 01.459-.44zm4.814-2.035a.46.46 0 01.553.45v4.754a.458.458 0 11-.918 0V15.48L3.74 17.202a.462.462 0 01-.655.016.462.462 0 01-.065-.082L.628 14.67a.459.459 0 01.658-.637l2.124 2.187 2.127-2.188a.46.46 0 01.235-.13zm2.068.004a.46.46 0 01.458.445v4.755a.46.46 0 01-.458.458.459.459 0 01-.458-.458V14.35a.459.459 0 01.458-.445zm1.973 2.014a.46.46 0 01.46.457v2.729a.46.46 0 01-.784.324.46.46 0 01-.134-.324v-2.729a.46.46 0 01.458-.458zm.002-2.045a.458.458 0 01.328.157l2.127 2.19 2.125-2.19a.459.459 0 01.784.318v4.756a.46.46 0 01-.455.458.46.46 0 01-.458-.458V15.48l-1.667 1.723a.46.46 0 01-.65.008l-.005-.005c0-.002-.002-.002-.004-.003l-2.455-2.534a.46.46 0 01-.008-.667.461.461 0 01.338-.128zm6.797 1.206a.46.46 0 01.53.651A1.966 1.966 0 0019.81 18.4a.462.462 0 01.623.18.46.46 0 01-.181.624 2.863 2.863 0 01-1.38.353l-.142-.004a2.88 2.88 0 01-2.393-4.263.461.461 0 01.274-.21zm.864-.931a2.884 2.884 0 013.915 3.914.46.46 0 01-.402.24l-.057-.004a.458.458 0 01-.164-.055.46.46 0 01-.182-.622 1.967 1.967 0 00-2.669-2.67.459.459 0 11-.441-.803zM9.59 6.368c1.481 0 1.696 1.202 1.696 1.654v2.648h-.917v-.432c-.26.346-.792.535-1.36.535-.133 0-1.289-.03-1.384-1.136-.082-.932.675-1.61 2.053-1.61h.691c0-.563-.367-.886-.983-.886-.44.013-.864.174-1.2.458l-.36-.664c.484-.379 1.012-.567 1.764-.567zm4.427.1c1.263 0 2.082.97 2.083 2.15 0 1.181-.824 2.154-2.083 2.154-1.26 0-2.084-.972-2.084-2.152 0-1.18.82-2.153 2.084-2.153zm6.801.015c.68 0 1.202.465 1.197 1.548v2.642H21.1V8.29c0-.312-.002-.98-.63-.98s-.628.667-.628.838v2.524h-.89V8.148c0-.17-.001-.838-.63-.838-.628 0-.628.668-.628.98v2.383h-.917v-4.03h.917V7a1.22 1.22 0 01.947-.516c.398 0 .76.193.982.686a1.321 1.321 0 011.195-.686zm-18.093.872l1.457-1.772H5.32L3.311 8.07l2.14 2.602H4.24L2.725 8.796 1.21 10.672H0L2.138 8.07.13 5.583h1.138l1.458 1.772zm4.149 3.317h-.916V6.644h.916v4.028zm16.99 0h-.916V6.644h.916v4.028zM9.925 8.71c-1.055 0-1.359.412-1.326.742.032.329.324.537.757.537a1.013 1.013 0 001.014-.968l.002-.31h-.447zM14.018 7.3c-.663 0-1.184.487-1.184 1.32 0 .832.52 1.32 1.184 1.32.662 0 1.182-.49 1.182-1.32 0-.832-.52-1.32-1.182-1.32zM6.417 5.001a.568.568 0 01.587.582.588.588 0 01-1.175 0A.57.57 0 016.417 5zm16.991 0a.57.57 0 01.592.582.588.588 0 01-1.174 0 .57.57 0 01.357-.542.572.572 0 01.225-.04z"></path></svg>`,
	"xiaomitokenplan": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M.958 15.936a.459.459 0 01.459.44v2.729a.46.46 0 01-.918 0v-2.729a.459.459 0 01.459-.44zm4.814-2.035a.46.46 0 01.553.45v4.754a.458.458 0 11-.918 0V15.48L3.74 17.202a.462.462 0 01-.655.016.462.462 0 01-.065-.082L.628 14.67a.459.459 0 01.658-.637l2.124 2.187 2.127-2.188a.46.46 0 01.235-.13zm2.068.004a.46.46 0 01.458.445v4.755a.46.46 0 01-.458.458.459.459 0 01-.458-.458V14.35a.459.459 0 01.458-.445zm1.973 2.014a.46.46 0 01.46.457v2.729a.46.46 0 01-.784.324.46.46 0 01-.134-.324v-2.729a.46.46 0 01.458-.458zm.002-2.045a.458.458 0 01.328.157l2.127 2.19 2.125-2.19a.459.459 0 01.784.318v4.756a.46.46 0 01-.455.458.46.46 0 01-.458-.458V15.48l-1.667 1.723a.46.46 0 01-.65.008l-.005-.005c0-.002-.002-.002-.004-.003l-2.455-2.534a.46.46 0 01-.008-.667.461.461 0 01.338-.128zm6.797 1.206a.46.46 0 01.53.651A1.966 1.966 0 0019.81 18.4a.462.462 0 01.623.18.46.46 0 01-.181.624 2.863 2.863 0 01-1.38.353l-.142-.004a2.88 2.88 0 01-2.393-4.263.461.461 0 01.274-.21zm.864-.931a2.884 2.884 0 013.915 3.914.46.46 0 01-.402.24l-.057-.004a.458.458 0 01-.164-.055.46.46 0 01-.182-.622 1.967 1.967 0 00-2.669-2.67.459.459 0 11-.441-.803zM9.59 6.368c1.481 0 1.696 1.202 1.696 1.654v2.648h-.917v-.432c-.26.346-.792.535-1.36.535-.133 0-1.289-.03-1.384-1.136-.082-.932.675-1.61 2.053-1.61h.691c0-.563-.367-.886-.983-.886-.44.013-.864.174-1.2.458l-.36-.664c.484-.379 1.012-.567 1.764-.567zm4.427.1c1.263 0 2.082.97 2.083 2.15 0 1.181-.824 2.154-2.083 2.154-1.26 0-2.084-.972-2.084-2.152 0-1.18.82-2.153 2.084-2.153zm6.801.015c.68 0 1.202.465 1.197 1.548v2.642H21.1V8.29c0-.312-.002-.98-.63-.98s-.628.667-.628.838v2.524h-.89V8.148c0-.17-.001-.838-.63-.838-.628 0-.628.668-.628.98v2.383h-.917v-4.03h.917V7a1.22 1.22 0 01.947-.516c.398 0 .76.193.982.686a1.321 1.321 0 011.195-.686zm-18.093.872l1.457-1.772H5.32L3.311 8.07l2.14 2.602H4.24L2.725 8.796 1.21 10.672H0L2.138 8.07.13 5.583h1.138l1.458 1.772zm4.149 3.317h-.916V6.644h.916v4.028zm16.99 0h-.916V6.644h.916v4.028zM9.925 8.71c-1.055 0-1.359.412-1.326.742.032.329.324.537.757.537a1.013 1.013 0 001.014-.968l.002-.31h-.447zM14.018 7.3c-.663 0-1.184.487-1.184 1.32 0 .832.52 1.32 1.184 1.32.662 0 1.182-.49 1.182-1.32 0-.832-.52-1.32-1.182-1.32zM6.417 5.001a.568.568 0 01.587.582.588.588 0 01-1.175 0A.57.57 0 016.417 5zm16.991 0a.57.57 0 01.592.582.588.588 0 01-1.174 0 .57.57 0 01.357-.542.572.572 0 01.225-.04z"></path></svg>`,
	"xiaomitokenplanams": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M.958 15.936a.459.459 0 01.459.44v2.729a.46.46 0 01-.918 0v-2.729a.459.459 0 01.459-.44zm4.814-2.035a.46.46 0 01.553.45v4.754a.458.458 0 11-.918 0V15.48L3.74 17.202a.462.462 0 01-.655.016.462.462 0 01-.065-.082L.628 14.67a.459.459 0 01.658-.637l2.124 2.187 2.127-2.188a.46.46 0 01.235-.13zm2.068.004a.46.46 0 01.458.445v4.755a.46.46 0 01-.458.458.459.459 0 01-.458-.458V14.35a.459.459 0 01.458-.445zm1.973 2.014a.46.46 0 01.46.457v2.729a.46.46 0 01-.784.324.46.46 0 01-.134-.324v-2.729a.46.46 0 01.458-.458zm.002-2.045a.458.458 0 01.328.157l2.127 2.19 2.125-2.19a.459.459 0 01.784.318v4.756a.46.46 0 01-.455.458.46.46 0 01-.458-.458V15.48l-1.667 1.723a.46.46 0 01-.65.008l-.005-.005c0-.002-.002-.002-.004-.003l-2.455-2.534a.46.46 0 01-.008-.667.461.461 0 01.338-.128zm6.797 1.206a.46.46 0 01.53.651A1.966 1.966 0 0019.81 18.4a.462.462 0 01.623.18.46.46 0 01-.181.624 2.863 2.863 0 01-1.38.353l-.142-.004a2.88 2.88 0 01-2.393-4.263.461.461 0 01.274-.21zm.864-.931a2.884 2.884 0 013.915 3.914.46.46 0 01-.402.24l-.057-.004a.458.458 0 01-.164-.055.46.46 0 01-.182-.622 1.967 1.967 0 00-2.669-2.67.459.459 0 11-.441-.803zM9.59 6.368c1.481 0 1.696 1.202 1.696 1.654v2.648h-.917v-.432c-.26.346-.792.535-1.36.535-.133 0-1.289-.03-1.384-1.136-.082-.932.675-1.61 2.053-1.61h.691c0-.563-.367-.886-.983-.886-.44.013-.864.174-1.2.458l-.36-.664c.484-.379 1.012-.567 1.764-.567zm4.427.1c1.263 0 2.082.97 2.083 2.15 0 1.181-.824 2.154-2.083 2.154-1.26 0-2.084-.972-2.084-2.152 0-1.18.82-2.153 2.084-2.153zm6.801.015c.68 0 1.202.465 1.197 1.548v2.642H21.1V8.29c0-.312-.002-.98-.63-.98s-.628.667-.628.838v2.524h-.89V8.148c0-.17-.001-.838-.63-.838-.628 0-.628.668-.628.98v2.383h-.917v-4.03h.917V7a1.22 1.22 0 01.947-.516c.398 0 .76.193.982.686a1.321 1.321 0 011.195-.686zm-18.093.872l1.457-1.772H5.32L3.311 8.07l2.14 2.602H4.24L2.725 8.796 1.21 10.672H0L2.138 8.07.13 5.583h1.138l1.458 1.772zm4.149 3.317h-.916V6.644h.916v4.028zm16.99 0h-.916V6.644h.916v4.028zM9.925 8.71c-1.055 0-1.359.412-1.326.742.032.329.324.537.757.537a1.013 1.013 0 001.014-.968l.002-.31h-.447zM14.018 7.3c-.663 0-1.184.487-1.184 1.32 0 .832.52 1.32 1.184 1.32.662 0 1.182-.49 1.182-1.32 0-.832-.52-1.32-1.182-1.32zM6.417 5.001a.568.568 0 01.587.582.588.588 0 01-1.175 0A.57.57 0 016.417 5zm16.991 0a.57.57 0 01.592.582.588.588 0 01-1.174 0 .57.57 0 01.357-.542.572.572 0 01.225-.04z"></path></svg>`,
	"xiaomitokenplancn": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M.958 15.936a.459.459 0 01.459.44v2.729a.46.46 0 01-.918 0v-2.729a.459.459 0 01.459-.44zm4.814-2.035a.46.46 0 01.553.45v4.754a.458.458 0 11-.918 0V15.48L3.74 17.202a.462.462 0 01-.655.016.462.462 0 01-.065-.082L.628 14.67a.459.459 0 01.658-.637l2.124 2.187 2.127-2.188a.46.46 0 01.235-.13zm2.068.004a.46.46 0 01.458.445v4.755a.46.46 0 01-.458.458.459.459 0 01-.458-.458V14.35a.459.459 0 01.458-.445zm1.973 2.014a.46.46 0 01.46.457v2.729a.46.46 0 01-.784.324.46.46 0 01-.134-.324v-2.729a.46.46 0 01.458-.458zm.002-2.045a.458.458 0 01.328.157l2.127 2.19 2.125-2.19a.459.459 0 01.784.318v4.756a.46.46 0 01-.455.458.46.46 0 01-.458-.458V15.48l-1.667 1.723a.46.46 0 01-.65.008l-.005-.005c0-.002-.002-.002-.004-.003l-2.455-2.534a.46.46 0 01-.008-.667.461.461 0 01.338-.128zm6.797 1.206a.46.46 0 01.53.651A1.966 1.966 0 0019.81 18.4a.462.462 0 01.623.18.46.46 0 01-.181.624 2.863 2.863 0 01-1.38.353l-.142-.004a2.88 2.88 0 01-2.393-4.263.461.461 0 01.274-.21zm.864-.931a2.884 2.884 0 013.915 3.914.46.46 0 01-.402.24l-.057-.004a.458.458 0 01-.164-.055.46.46 0 01-.182-.622 1.967 1.967 0 00-2.669-2.67.459.459 0 11-.441-.803zM9.59 6.368c1.481 0 1.696 1.202 1.696 1.654v2.648h-.917v-.432c-.26.346-.792.535-1.36.535-.133 0-1.289-.03-1.384-1.136-.082-.932.675-1.61 2.053-1.61h.691c0-.563-.367-.886-.983-.886-.44.013-.864.174-1.2.458l-.36-.664c.484-.379 1.012-.567 1.764-.567zm4.427.1c1.263 0 2.082.97 2.083 2.15 0 1.181-.824 2.154-2.083 2.154-1.26 0-2.084-.972-2.084-2.152 0-1.18.82-2.153 2.084-2.153zm6.801.015c.68 0 1.202.465 1.197 1.548v2.642H21.1V8.29c0-.312-.002-.98-.63-.98s-.628.667-.628.838v2.524h-.89V8.148c0-.17-.001-.838-.63-.838-.628 0-.628.668-.628.98v2.383h-.917v-4.03h.917V7a1.22 1.22 0 01.947-.516c.398 0 .76.193.982.686a1.321 1.321 0 011.195-.686zm-18.093.872l1.457-1.772H5.32L3.311 8.07l2.14 2.602H4.24L2.725 8.796 1.21 10.672H0L2.138 8.07.13 5.583h1.138l1.458 1.772zm4.149 3.317h-.916V6.644h.916v4.028zm16.99 0h-.916V6.644h.916v4.028zM9.925 8.71c-1.055 0-1.359.412-1.326.742.032.329.324.537.757.537a1.013 1.013 0 001.014-.968l.002-.31h-.447zM14.018 7.3c-.663 0-1.184.487-1.184 1.32 0 .832.52 1.32 1.184 1.32.662 0 1.182-.49 1.182-1.32 0-.832-.52-1.32-1.182-1.32zM6.417 5.001a.568.568 0 01.587.582.588.588 0 01-1.175 0A.57.57 0 016.417 5zm16.991 0a.57.57 0 01.592.582.588.588 0 01-1.174 0 .57.57 0 01.357-.542.572.572 0 01.225-.04z"></path></svg>`,
	"xiaomitokenplansgp": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M.958 15.936a.459.459 0 01.459.44v2.729a.46.46 0 01-.918 0v-2.729a.459.459 0 01.459-.44zm4.814-2.035a.46.46 0 01.553.45v4.754a.458.458 0 11-.918 0V15.48L3.74 17.202a.462.462 0 01-.655.016.462.462 0 01-.065-.082L.628 14.67a.459.459 0 01.658-.637l2.124 2.187 2.127-2.188a.46.46 0 01.235-.13zm2.068.004a.46.46 0 01.458.445v4.755a.46.46 0 01-.458.458.459.459 0 01-.458-.458V14.35a.459.459 0 01.458-.445zm1.973 2.014a.46.46 0 01.46.457v2.729a.46.46 0 01-.784.324.46.46 0 01-.134-.324v-2.729a.46.46 0 01.458-.458zm.002-2.045a.458.458 0 01.328.157l2.127 2.19 2.125-2.19a.459.459 0 01.784.318v4.756a.46.46 0 01-.455.458.46.46 0 01-.458-.458V15.48l-1.667 1.723a.46.46 0 01-.65.008l-.005-.005c0-.002-.002-.002-.004-.003l-2.455-2.534a.46.46 0 01-.008-.667.461.461 0 01.338-.128zm6.797 1.206a.46.46 0 01.53.651A1.966 1.966 0 0019.81 18.4a.462.462 0 01.623.18.46.46 0 01-.181.624 2.863 2.863 0 01-1.38.353l-.142-.004a2.88 2.88 0 01-2.393-4.263.461.461 0 01.274-.21zm.864-.931a2.884 2.884 0 013.915 3.914.46.46 0 01-.402.24l-.057-.004a.458.458 0 01-.164-.055.46.46 0 01-.182-.622 1.967 1.967 0 00-2.669-2.67.459.459 0 11-.441-.803zM9.59 6.368c1.481 0 1.696 1.202 1.696 1.654v2.648h-.917v-.432c-.26.346-.792.535-1.36.535-.133 0-1.289-.03-1.384-1.136-.082-.932.675-1.61 2.053-1.61h.691c0-.563-.367-.886-.983-.886-.44.013-.864.174-1.2.458l-.36-.664c.484-.379 1.012-.567 1.764-.567zm4.427.1c1.263 0 2.082.97 2.083 2.15 0 1.181-.824 2.154-2.083 2.154-1.26 0-2.084-.972-2.084-2.152 0-1.18.82-2.153 2.084-2.153zm6.801.015c.68 0 1.202.465 1.197 1.548v2.642H21.1V8.29c0-.312-.002-.98-.63-.98s-.628.667-.628.838v2.524h-.89V8.148c0-.17-.001-.838-.63-.838-.628 0-.628.668-.628.98v2.383h-.917v-4.03h.917V7a1.22 1.22 0 01.947-.516c.398 0 .76.193.982.686a1.321 1.321 0 011.195-.686zm-18.093.872l1.457-1.772H5.32L3.311 8.07l2.14 2.602H4.24L2.725 8.796 1.21 10.672H0L2.138 8.07.13 5.583h1.138l1.458 1.772zm4.149 3.317h-.916V6.644h.916v4.028zm16.99 0h-.916V6.644h.916v4.028zM9.925 8.71c-1.055 0-1.359.412-1.326.742.032.329.324.537.757.537a1.013 1.013 0 001.014-.968l.002-.31h-.447zM14.018 7.3c-.663 0-1.184.487-1.184 1.32 0 .832.52 1.32 1.184 1.32.662 0 1.182-.49 1.182-1.32 0-.832-.52-1.32-1.182-1.32zM6.417 5.001a.568.568 0 01.587.582.588.588 0 01-1.175 0A.57.57 0 016.417 5zm16.991 0a.57.57 0 01.592.582.588.588 0 01-1.174 0 .57.57 0 01.357-.542.572.572 0 01.225-.04z"></path></svg>`,
	"zai": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z"></path></svg>`,
	"zaicn": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z"></path></svg>`,
	"zaicoding": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z"></path></svg>`,
	"zaicodingcn": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z"></path></svg>`,
	"opencode": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd"><path d="M16 6H8v12h8V6zm4 16H4V2h16v20z"></path></svg>`,
	"opencodego": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M16 6H8v12h8V6zm4 16H4V2h16v20z"/></svg>`,
};


// ──── Provider catalog (chat) ────

/** Embedding model choices for a provider family (used by the embedding
 *  provider editors and the General tab's combined service/model dropdown). */
export function embeddingModelChoices(kind: EmbeddingProvider): Record<string, string> {
	if (kind === "huggingface") {
		return {
			"BAAI/bge-m3": `BAAI/bge-m3 (${t("modelRecommended")})`,
			"BAAI/bge-large-zh-v1.5": `BAAI/bge-large-zh-v1.5 (${t("modelZhOptimized")})`,
			"BAAI/bge-large-en-v1.5": `BAAI/bge-large-en-v1.5 (${t("modelEnOptimized")})`,
			"intfloat/multilingual-e5-large": `intfloat/multilingual-e5-large (${t("modelZhOptimized")})`,
		};
	}
	return {
		"BAAI/bge-m3": `BAAI/bge-m3 (${t("modelRecommended")})`,
		"Pro/BAAI/bge-m3": `Pro/BAAI/bge-m3 (${t("modelEnhanced")})`,
		"BAAI/bge-large-zh-v1.5": `BAAI/bge-large-zh-v1.5 (${t("modelZhOptimized")})`,
		"BAAI/bge-large-en-v1.5": `BAAI/bge-large-en-v1.5 (${t("modelEnOptimized")})`,
	};
}

export interface CatalogEntry {
	name: string;
	baseUrl: string;
	apiFormat: ChatApiFormat;
	/** Explicit chat path appended to baseUrl when the provider's real path
	 *  carries no bare "/v1" segment (defaults per apiFormat: openai →
	 *  "/v1/chat/completions", anthropic → "/v1/messages"). */
	wirePath?: string;
	/** Console page where the user creates an API key (编辑弹窗"获取 Key"
	 *  按钮的跳转目标；未配置的供应商不显示该按钮）。 */
	keysUrl?: string;
	/** Embeddings path override (bridged to the provider instance, read by
	 *  embedding-client) — see ModelProvider.embedPath. */
	embedPath?: string;
	/** The endpoint needs no API key (local runtimes like Ollama): the guide's
	 *  key step lets an empty key through. */
	keyOptional?: boolean;
	models: ChatModel[];
}

/** 目录条目的完整请求端点（区别于 Base URL——它是实际发请求的完整 URL）：
 *  Base URL + wirePath，没有 wirePath 时按协议默认路径拼（openai →
 *  "/v1/chat/completions"，anthropic → "/v1/messages"）；wirePath "/" 表示
 *  Base URL 本身就是端点。与 chat-client 的 chatEndpoint 拼接规则一致。 */
export function catalogEndpoint(entry: CatalogEntry): string {
	return modelEndpoint(entry.baseUrl, entry.wirePath, entry.apiFormat === "anthropic" ? "/v1/messages" : "/v1/chat/completions");
}

/**
 * Built-in chat provider directory, statically embedded from the pi-ai
 * provider catalog (`@earendil-works/pi-ai` — the same catalog the
 * deepseek-harness ships). baseUrl follows Semlink's wire convention:
 * OpenAI-compatible endpoints hit `${baseUrl}/v1/chat/completions` and
 * Anthropic-compatible ones `${baseUrl}/v1/messages`, so trailing "/v1" on
 * the upstream base URL is dropped. Entries whose upstream path deviates
 * from that shape (no bare "/v1" before the operation) set `wirePath`
 * instead. Entries that need account-specific paths carry "{placeholder}"
 * segments the user fills in on creation.
 */
export const CHAT_CATALOG: CatalogEntry[] = presets([
	{
		name: "OpenAI",
		baseUrl: "https://api.openai.com",
		keysUrl: "https://platform.openai.com/api-keys",
		apiFormat: "openai",
		models: [
			{ id: "gpt-6.1-sol", contextWindow: 1050000 },
			{ id: "gpt-6-sol", contextWindow: 1050000 },
			{ id: "gpt-6-luna", contextWindow: 1050000 },
			{ id: "gpt-5.6-sol", contextWindow: 1050000 },
			{ id: "gpt-5.2", contextWindow: 400000 },
		],
	},
	{
		name: "Anthropic",
		baseUrl: "https://api.anthropic.com",
		keysUrl: "https://console.anthropic.com/settings/keys",
		apiFormat: "anthropic",
		models: [
			{ id: "claude-fable-5-1", contextWindow: 1000000 },
			{ id: "claude-fable-5", contextWindow: 1000000 },
			{ id: "claude-opus-5-5", contextWindow: 1000000 },
			{ id: "claude-sonnet-5-5", contextWindow: 1000000 },
			{ id: "claude-haiku-5-5", contextWindow: 1000000 },
		],
	},
	{
		name: "Google",
		// Gemini's OpenAI-compat surface: full chat URL is
		// …/v1beta/openai/chat/completions — no "/v1" segment, hence wirePath.
		baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
		keysUrl: "https://aistudio.google.com/apikey",
		wirePath: "/chat/completions",
		apiFormat: "openai",
		models: [
			{ id: "gemini-4-argon", contextWindow: 1048576 },
			{ id: "gemini-3.8-flash", contextWindow: 1048576 },
			{ id: "gemini-3.7-flash", contextWindow: 1048576 },
			{ id: "gemini-3.6-flash", contextWindow: 1048576 },
			{ id: "gemini-3.1-pro-preview", contextWindow: 1048576 },
		],
	},
	{
		name: "Meta",
		baseUrl: "https://api.meta.ai",
		keysUrl: "https://dev.meta.ai",
		apiFormat: "openai",
		models: [
			{ id: "muse-spark-1.3", contextWindow: 1048576 },
			{ id: "muse-spark-1.2", contextWindow: 1048576 },
			{ id: "muse-wonder", contextWindow: 1048576 },
			{ id: "muse-glimmer-30b", contextWindow: 1048576 },
		],
	},
	{
		name: "SpaceXAI",
		baseUrl: "https://api.x.ai",
		keysUrl: "https://console.x.ai",
		apiFormat: "openai",
		models: [
			{ id: "grok-4.6", contextWindow: 500000 },
			{ id: "grok-4.5", contextWindow: 500000 },
			{ id: "grok-4.3", contextWindow: 1000000 },
		],
	},
	{
		name: "OpenRouter",
		baseUrl: "https://openrouter.ai/api",
		keysUrl: "https://openrouter.ai/keys",
		apiFormat: "openai",
		models: [
			{ id: "minimax/minimax-m3.1-flash:free", contextWindow: 1000000 },
			{ id: "deepseek/deepseek-v4.1-flash-1017", contextWindow: 1048576 },
			{ id: "elorian/glimpse", contextWindow: 262144 },
			{ id: "xingchen-agi/xing4.0-29b-a4b:free", contextWindow: 262144 },
			{ id: "reflection/beam-1.0-501b-a23b", contextWindow: 1048576 },
			{ id: "inception/mercury-3", contextWindow: 1000000 },
			{ id: "moondream/moondream3-preview", contextWindow: 32000 },
			{ id: "moondream/moondream3.1-9b-a2b", contextWindow: 32000 },
			{ id: "meta/muse-spark-open", contextWindow: 1048576 },
			{ id: "nvidia/nemotron-3.5-super-vl", contextWindow: 1048576 },
			{ id: "nvidia/nemotron-3.5-super-vl:free", contextWindow: 1000000 },
			{ id: "unbiased/pareto-26.10", contextWindow: 1048576 },
			{ id: "~unbiased/pareto-latest", contextWindow: 1048576 },
			{ id: "unbiased/pareto-26.9", contextWindow: 262144 },
			{ id: "liquid/lfm-2.5-24b-a2b", contextWindow: 128000 },
			{ id: "google/gemini-4-argon", contextWindow: 1048576 },
			{ id: "google/gemini-4-argon:batch", contextWindow: 1048576 },
			{ id: "scaledown/summarize", contextWindow: 1000000 },
			{ id: "scaledown/extract", contextWindow: 1000000 },
			{ id: "meta/muse-wonder", contextWindow: 1048576 },
			{ id: "stepfun/step-5-preview", contextWindow: 1048576 },
			{ id: "anthropic/claude-haiku-5.5", contextWindow: 1000000 },
			{ id: "anthropic/claude-haiku-5.5:batch", contextWindow: 1000000 },
			{ id: "google/gemini-nano-banana-2.1", contextWindow: 65536 },
			{ id: "mistralai/mistral-large-4-0", contextWindow: 1048576 },
			{ id: "inclusionai/ling-3.1-flash", contextWindow: 262144 },
			{ id: "openai/gpt-6.1-sol-pro", contextWindow: 1050000 },
			{ id: "openai/gpt-6.1-sol-pro:batch", contextWindow: 1050000 },
			{ id: "openai/gpt-6.1-sol", contextWindow: 1050000 },
			{ id: "openai/gpt-6.1-sol:batch", contextWindow: 1050000 },
			{ id: "anthropic/claude-sonnet-5.5", contextWindow: 1000000 },
			{ id: "anthropic/claude-sonnet-5.5:batch", contextWindow: 1000000 },
			{ id: "typesafe/jev-router", contextWindow: 1000000 },
			{ id: "perceptron/perceptron-mk1.5", contextWindow: 36864 },
			{ id: "fireworks/ember-1", contextWindow: 1048576 },
			{ id: "z-ai/glm-5.3-prime", contextWindow: 1000000 },
			{ id: "qwen/qwen3.8-max-prime", contextWindow: 1000000 },
			{ id: "aion-labs/aion-3.5-mini", contextWindow: 262144 },
			{ id: "aion-labs/aion-3.5", contextWindow: 262144 },
			{ id: "upstage/solar-mini4", contextWindow: 524288 },
			{ id: "cohere/command-a-plus", contextWindow: 192000 },
			{ id: "openai/gpt-6-luna-pro", contextWindow: 1050000 },
			{ id: "openai/gpt-6-luna-pro:batch", contextWindow: 1050000 },
			{ id: "openai/gpt-6-luna", contextWindow: 1050000 },
			{ id: "openai/gpt-6-luna:batch", contextWindow: 1050000 },
			{ id: "openai/gpt-6-sol-pro", contextWindow: 1050000 },
			{ id: "openai/gpt-6-sol-pro:batch", contextWindow: 1050000 },
			{ id: "openai/gpt-6-sol", contextWindow: 1050000 },
			{ id: "openai/gpt-6-sol:batch", contextWindow: 1050000 },
			{ id: "anthropic/claude-opus-5.5", contextWindow: 1000000 },
			{ id: "anthropic/claude-opus-5.5:batch", contextWindow: 1000000 },
			{ id: "nvidia/switchyard", contextWindow: 1000000 },
			{ id: "xiaomi/mimo-v2.6-pro-ultraspeed", contextWindow: 1048576 },
			{ id: "xiaomi/mimo-v2.6-flash", contextWindow: 1050000 },
			{ id: "xiaomi/mimo-v2.6-pro", contextWindow: 1050000 },
			{ id: "x-ai/grok-4.7", contextWindow: 500000 },
			{ id: "qwen/qwen3.8-omni-flash", contextWindow: 1000000 },
			{ id: "prism-ml/ternary-bonsai-2-27b", contextWindow: 262144 },
			{ id: "z-ai/glm-5.3-flashx", contextWindow: 1048576 },
			{ id: "~deepseek/deepseek-pro-latest", contextWindow: 1048576 },
			{ id: "~deepseek/deepseek-flash-latest", contextWindow: 1048576 },
			{ id: "inference-net/schematron-v2-turbo", contextWindow: 128000 },
			{ id: "inference-net/schematron-v2-small", contextWindow: 128000 },
			{ id: "~openai/gpt-astra-latest", contextWindow: 1050000 },
			{ id: "~openai/gpt-sol-latest", contextWindow: 1050000 },
			{ id: "~openai/gpt-terra-latest", contextWindow: 1050000 },
			{ id: "~openai/gpt-luna-latest", contextWindow: 1050000 },
			{ id: "sakana/fugu-ultra-v2", contextWindow: 1000000 },
			{ id: "sakana/fugu-max", contextWindow: 1000000 },
			{ id: "inclusionai/ling-3.0-flash-vl", contextWindow: 131072 },
			{ id: "deepseek/deepseek-v4.1-flash", contextWindow: 1048576 },
			{ id: "deepseek/deepseek-v4.1-flash:batch", contextWindow: 1048576 },
			{ id: "inception/mercury-2.5", contextWindow: 260000 },
			{ id: "nex-agi/nex-n2.5-mini", contextWindow: 262144 },
			{ id: "nex-agi/nex-n2.5-pro", contextWindow: 262144 },
			{ id: "openai/gpt-6-astra", contextWindow: 1050000 },
			{ id: "openai/gpt-6-astra:batch", contextWindow: 1050000 },
			{ id: "openai/gpt-6-astra-pro", contextWindow: 1050000 },
			{ id: "openai/gpt-6-astra-pro:batch", contextWindow: 1050000 },
			{ id: "qwen/qwen3.8-max-0902", contextWindow: 1000000 },
			{ id: "meta/muse-spark-1.3-contributor", contextWindow: 1048576 },
			{ id: "meta/muse-spark-1.3", contextWindow: 1048576 },
			{ id: "google/gemini-3.8-flash", contextWindow: 1048576 },
			{ id: "google/gemini-3.8-flash:batch", contextWindow: 1048576 },
			{ id: "anthropic/claude-fable-5.1", contextWindow: 1000000 },
			{ id: "anthropic/claude-fable-5.1:batch", contextWindow: 1000000 },
			{ id: "ibm-granite/granite-4.2-8b", contextWindow: 131072 },
			{ id: "tencent/hy4-preview", contextWindow: 1048576 },
			{ id: "~z-ai/glm-flash-latest", contextWindow: 1048576 },
			{ id: "qwen/qwen3.8-flash", contextWindow: 1000000 },
			{ id: "z-ai/glm-5.3-flash", contextWindow: 1048576 },
			{ id: "z-ai/glm-5.3-flash:batch", contextWindow: 1048576 },
			{ id: "meta/muse-spark-1.2-contributor", contextWindow: 1048576 },
			{ id: "deepseek/deepseek-v4-flash-vision-exp", contextWindow: 1048576 },
			{ id: "tencent/hy-mt2-1.8b", contextWindow: 8192 },
			{ id: "tencent/hy-mt2-30b-a3b", contextWindow: 8192 },
			{ id: "~z-ai/glm-latest", contextWindow: 1048576 },
			{ id: "tencent/hy-mt2-7b", contextWindow: 8192 },
			{ id: "z-ai/glm-5.3", contextWindow: 1048576 },
			{ id: "z-ai/glm-5.3:batch", contextWindow: 1048576 },
			{ id: "qwen/qwen3.8-27b", contextWindow: 1000000 },
			{ id: "dots-studio/dots-3-note-preview:free", contextWindow: 512000 },
			{ id: "google/gemini-3.7-flash", contextWindow: 1048576 },
			{ id: "google/gemini-3.7-flash:batch", contextWindow: 1048576 },
			{ id: "bytedance-seed/seed-2-1-turbo", contextWindow: 262144 },
			{ id: "qwen/qwen3.8-2.4t-a95b", contextWindow: 1048576 },
			{ id: "bytedance-seed/seed-2.0-code", contextWindow: 262144 },
			{ id: "deepseek/deepseek-v4-pro-0813", contextWindow: 1048576 },
			{ id: "x-ai/grok-4.6", contextWindow: 500000 },
			{ id: "liquid/lfm-2.5-2.6b:free", contextWindow: 65536 },
			{ id: "nvidia/nemotron-3.5-lightning", contextWindow: 262144 },
			{ id: "nvidia/nemotron-3.5-lightning:free", contextWindow: 1000000 },
			{ id: "sakana/sakana-namazu", contextWindow: 262144 },
			{ id: "upstage/solar-pro4", contextWindow: 524288 },
			{ id: "meta/muse-glimmer-30b", contextWindow: 131072 },
			{ id: "meta/muse-spark-1.2", contextWindow: 1048576 },
			{ id: "~deepseek/deepseek-v4-flash-latest", contextWindow: 1048576 },
			{ id: "deepseek/deepseek-v4-flash-0731", contextWindow: 1048576 },
			{ id: "thinkingmachines/inkling-small", contextWindow: 524288 },
			{ id: "thinkingmachines/inkling-small:free", contextWindow: 1048576 },
			{ id: "qwen/qwen3.7-flash", contextWindow: 1000000 },
			{ id: "anthropic/claude-opus-5", contextWindow: 1000000 },
			{ id: "anthropic/claude-opus-5:batch", contextWindow: 1000000 },
			{ id: "inclusionai/ling-3.0-flash", contextWindow: 262144 },
			{ id: "poolside/laguna-s-2.1", contextWindow: 1048576 },
			{ id: "poolside/laguna-s-2.1:free", contextWindow: 262144 },
			{ id: "google/gemini-3.6-flash", contextWindow: 1048576 },
			{ id: "google/gemini-3.6-flash:batch", contextWindow: 1048576 },
			{ id: "google/gemini-3.5-flash-lite", contextWindow: 1048576 },
			{ id: "google/gemini-3.5-flash-lite:batch", contextWindow: 1048576 },
			{ id: "meituan/longcat-2.0", contextWindow: 1048756 },
			{ id: "thinkingmachines/inkling", contextWindow: 524288 },
			{ id: "thinkingmachines/inkling:free", contextWindow: 1048576 },
			{ id: "openrouter/auto-beta", contextWindow: 2000000 },
			{ id: "moonshotai/kimi-k3", contextWindow: 1048576 },
			{ id: "moonshotai/kimi-k3:batch", contextWindow: 1048576 },
			{ id: "meta/muse-spark-1.1", contextWindow: 1048576 },
			{ id: "openai/gpt-5.6-luna-pro", contextWindow: 1050000 },
			{ id: "openai/gpt-5.6-luna-pro:batch", contextWindow: 1050000 },
			{ id: "openai/gpt-5.6-luna", contextWindow: 1050000 },
			{ id: "openai/gpt-5.6-luna:batch", contextWindow: 1050000 },
			{ id: "openai/gpt-5.6-terra-pro", contextWindow: 1050000 },
			{ id: "openai/gpt-5.6-terra-pro:batch", contextWindow: 1050000 },
			{ id: "openai/gpt-5.6-terra", contextWindow: 1050000 },
			{ id: "openai/gpt-5.6-terra:batch", contextWindow: 1050000 },
			{ id: "openai/gpt-5.6-sol-pro", contextWindow: 1050000 },
			{ id: "openai/gpt-5.6-sol-pro:batch", contextWindow: 1050000 },
			{ id: "openai/gpt-5.6-sol", contextWindow: 1050000 },
			{ id: "openai/gpt-5.6-sol:batch", contextWindow: 1050000 },
			{ id: "x-ai/grok-4.5", contextWindow: 500000 },
			{ id: "~x-ai/grok-latest", contextWindow: 500000 },
			{ id: "aion-labs/aion-3.0-mini", contextWindow: 131072 },
			{ id: "aion-labs/aion-3.0", contextWindow: 131072 },
			{ id: "tencent/hy3", contextWindow: 262144 },
			{ id: "poolside/laguna-xs-2.1", contextWindow: 262144 },
			{ id: "poolside/laguna-xs-2.1:free", contextWindow: 262144 },
			{ id: "anthropic/claude-sonnet-5", contextWindow: 1000000 },
			{ id: "anthropic/claude-sonnet-5:batch", contextWindow: 1000000 },
			{ id: "google/gemini-3.1-flash-lite-image", contextWindow: 65536 },
			{ id: "sakana/fugu-ultra", contextWindow: 1000000 },
			{ id: "google/gemini-3.1-flash-image", contextWindow: 131072 },
			{ id: "google/gemini-3-pro-image", contextWindow: 131072 },
			{ id: "cohere/north-mini-code:free", contextWindow: 256000 },
			{ id: "z-ai/glm-5.2", contextWindow: 1048576 },
			{ id: "openrouter/fusion", contextWindow: 1000000 },
			{ id: "moonshotai/kimi-k2.7-code", contextWindow: 262144 },
			{ id: "~anthropic/claude-fable-latest", contextWindow: 1000000 },
			{ id: "anthropic/claude-fable-5", contextWindow: 1000000 },
			{ id: "anthropic/claude-fable-5:batch", contextWindow: 1000000 },
			{ id: "nvidia/nemotron-3.5-content-safety", contextWindow: 131072 },
			{ id: "nvidia/nemotron-3.5-content-safety:free", contextWindow: 128000 },
			{ id: "nvidia/nemotron-3-ultra-550b-a55b", contextWindow: 262144 },
			{ id: "nvidia/nemotron-3-ultra-550b-a55b:free", contextWindow: 1000000 },
			{ id: "qwen/qwen3.7-plus", contextWindow: 1000000 },
			{ id: "qwen/qwen3.7-plus:batch", contextWindow: 262144 },
			{ id: "minimax/minimax-m3", contextWindow: 1048576 },
			{ id: "stepfun/step-3.7-flash", contextWindow: 262144 },
			{ id: "anthropic/claude-opus-4.8", contextWindow: 1000000 },
			{ id: "anthropic/claude-opus-4.8:batch", contextWindow: 1000000 },
			{ id: "qwen/qwen3.7-max", contextWindow: 1000000 },
			{ id: "x-ai/grok-build-0.1", contextWindow: 256000 },
			{ id: "google/gemini-3.5-flash", contextWindow: 1048576 },
			{ id: "google/gemini-3.5-flash:batch", contextWindow: 1048576 },
			{ id: "perceptron/perceptron-mk1", contextWindow: 32768 },
			{ id: "google/gemini-3.1-flash-lite", contextWindow: 1048576 },
			{ id: "google/gemini-3.1-flash-lite:batch", contextWindow: 1048576 },
			{ id: "openai/gpt-chat-latest", contextWindow: 400000 },
			{ id: "x-ai/grok-4.3", contextWindow: 1000000 },
			{ id: "x-ai/grok-4.3:batch", contextWindow: 1000000 },
			{ id: "mistralai/mistral-medium-3-5", contextWindow: 262144 },
			{ id: "mistralai/mistral-medium-3-5:batch", contextWindow: 262144 },
			{ id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free", contextWindow: 256000 },
			{ id: "~anthropic/claude-haiku-latest", contextWindow: 1000000 },
			{ id: "~openai/gpt-mini-latest", contextWindow: 400000 },
			{ id: "~google/gemini-pro-latest", contextWindow: 1048576 },
			{ id: "~moonshotai/kimi-latest", contextWindow: 1048576 },
			{ id: "~google/gemini-flash-latest", contextWindow: 1048576 },
			{ id: "~anthropic/claude-sonnet-latest", contextWindow: 1000000 },
			{ id: "qwen/qwen3.5-plus-20260420", contextWindow: 1000000 },
			{ id: "qwen/qwen3.6-flash", contextWindow: 1000000 },
			{ id: "qwen/qwen3.6-35b-a3b", contextWindow: 262144 },
			{ id: "qwen/qwen3.6-27b", contextWindow: 262144 },
			{ id: "openai/gpt-5.5-pro", contextWindow: 1050000 },
			{ id: "openai/gpt-5.5-pro:batch", contextWindow: 1050000 },
			{ id: "openai/gpt-5.5", contextWindow: 1050000 },
			{ id: "openai/gpt-5.5:batch", contextWindow: 1050000 },
			{ id: "deepseek/deepseek-v4-pro", contextWindow: 1048576 },
			{ id: "deepseek/deepseek-v4-flash", contextWindow: 1048576 },
			{ id: "tencent/hy3-preview", contextWindow: 262144 },
			{ id: "xiaomi/mimo-v2.5-pro", contextWindow: 1050000 },
			{ id: "xiaomi/mimo-v2.5", contextWindow: 1050000 },
			{ id: "openai/gpt-5.4-image-2", contextWindow: 272000 },
			{ id: "~anthropic/claude-opus-latest", contextWindow: 1000000 },
			{ id: "openrouter/pareto-code", contextWindow: 2000000 },
			{ id: "moonshotai/kimi-k2.6", contextWindow: 262144 },
			{ id: "anthropic/claude-opus-4.7", contextWindow: 1000000 },
			{ id: "anthropic/claude-opus-4.7:batch", contextWindow: 1000000 },
			{ id: "z-ai/glm-5.1", contextWindow: 204800 },
			{ id: "google/gemma-4-26b-a4b-it", contextWindow: 262144 },
			{ id: "google/gemma-4-26b-a4b-it:free", contextWindow: 262144 },
			{ id: "google/gemma-4-31b-it", contextWindow: 262144 },
			{ id: "google/gemma-4-31b-it:free", contextWindow: 262144 },
			{ id: "qwen/qwen3.6-plus", contextWindow: 1000000 },
			{ id: "z-ai/glm-5v-turbo", contextWindow: 202752 },
			{ id: "arcee-ai/trinity-large-thinking", contextWindow: 262144 },
			{ id: "x-ai/grok-4.20-multi-agent", contextWindow: 2000000 },
			{ id: "x-ai/grok-4.20", contextWindow: 2000000 },
			{ id: "google/lyria-3-pro-preview", contextWindow: 1048576 },
			{ id: "google/lyria-3-clip-preview", contextWindow: 1048576 },
			{ id: "rekaai/reka-edge", contextWindow: 16384 },
			{ id: "minimax/minimax-m2.7", contextWindow: 204800 },
			{ id: "openai/gpt-5.4-nano", contextWindow: 400000 },
			{ id: "openai/gpt-5.4-nano:batch", contextWindow: 400000 },
			{ id: "openai/gpt-5.4-mini", contextWindow: 400000 },
			{ id: "openai/gpt-5.4-mini:batch", contextWindow: 400000 },
			{ id: "mistralai/mistral-small-2603", contextWindow: 262144 },
			{ id: "mistralai/mistral-small-2603:batch", contextWindow: 262144 },
			{ id: "z-ai/glm-5-turbo", contextWindow: 202752 },
			{ id: "nvidia/nemotron-3-super-120b-a12b", contextWindow: 262144 },
			{ id: "nvidia/nemotron-3-super-120b-a12b:free", contextWindow: 262144 },
			{ id: "bytedance-seed/seed-2.0-lite", contextWindow: 262144 },
			{ id: "qwen/qwen3.5-9b", contextWindow: 262144 },
			{ id: "openai/gpt-5.4-pro", contextWindow: 1050000 },
			{ id: "openai/gpt-5.4-pro:batch", contextWindow: 1050000 },
			{ id: "openai/gpt-5.4", contextWindow: 1050000 },
			{ id: "openai/gpt-5.4:batch", contextWindow: 1050000 },
			{ id: "inception/mercury-2", contextWindow: 128000 },
			{ id: "google/gemini-3.1-flash-lite-preview", contextWindow: 1048576 },
			{ id: "bytedance-seed/seed-2.0-mini", contextWindow: 262144 },
			{ id: "google/gemini-3.1-flash-image-preview", contextWindow: 65536 },
			{ id: "qwen/qwen3.5-35b-a3b", contextWindow: 262144 },
			{ id: "qwen/qwen3.5-27b", contextWindow: 262144 },
			{ id: "qwen/qwen3.5-122b-a10b", contextWindow: 262144 },
			{ id: "qwen/qwen3.5-flash-02-23", contextWindow: 1000000 },
			{ id: "google/gemini-3.1-pro-preview-customtools", contextWindow: 1048576 },
			{ id: "openai/gpt-5.3-codex", contextWindow: 400000 },
			{ id: "aion-labs/aion-2.0", contextWindow: 131072 },
			{ id: "google/gemini-3.1-pro-preview", contextWindow: 1048576 },
			{ id: "google/gemini-3.1-pro-preview:batch", contextWindow: 1048576 },
			{ id: "anthropic/claude-sonnet-4.6", contextWindow: 1000000 },
			{ id: "anthropic/claude-sonnet-4.6:batch", contextWindow: 1000000 },
			{ id: "qwen/qwen3.5-plus-02-15", contextWindow: 1000000 },
			{ id: "qwen/qwen3.5-397b-a17b", contextWindow: 262144 },
			{ id: "minimax/minimax-m2.5", contextWindow: 204800 },
			{ id: "z-ai/glm-5", contextWindow: 204800 },
			{ id: "anthropic/claude-opus-4.6", contextWindow: 1000000 },
			{ id: "anthropic/claude-opus-4.6:batch", contextWindow: 1000000 },
			{ id: "qwen/qwen3-coder-next", contextWindow: 262144 },
			{ id: "openrouter/free", contextWindow: 200000 },
			{ id: "stepfun/step-3.5-flash", contextWindow: 262144 },
			{ id: "moonshotai/kimi-k2.5", contextWindow: 262144 },
			{ id: "upstage/solar-pro-3", contextWindow: 131072 },
			{ id: "minimax/minimax-m2-her", contextWindow: 65536 },
			{ id: "writer/palmyra-x5", contextWindow: 1040000 },
			{ id: "openai/gpt-audio", contextWindow: 128000 },
			{ id: "openai/gpt-audio-mini", contextWindow: 128000 },
			{ id: "z-ai/glm-4.7-flash", contextWindow: 200000 },
			{ id: "openai/gpt-5.2-codex", contextWindow: 400000 },
			{ id: "bytedance-seed/seed-1.6-flash", contextWindow: 262144 },
			{ id: "bytedance-seed/seed-1.6", contextWindow: 262144 },
			{ id: "minimax/minimax-m2.1", contextWindow: 204800 },
			{ id: "z-ai/glm-4.7", contextWindow: 204800 },
			{ id: "google/gemini-3-flash-preview", contextWindow: 1048576 },
			{ id: "google/gemini-3-flash-preview:batch", contextWindow: 1048576 },
			{ id: "nvidia/nemotron-3-nano-30b-a3b", contextWindow: 262144 },
			{ id: "openai/gpt-5.2-chat", contextWindow: 128000 },
			{ id: "openai/gpt-5.2-pro", contextWindow: 400000 },
			{ id: "openai/gpt-5.2-pro:batch", contextWindow: 400000 },
			{ id: "openai/gpt-5.2", contextWindow: 400000 },
			{ id: "openai/gpt-5.2:batch", contextWindow: 400000 },
			{ id: "mistralai/devstral-2512", contextWindow: 262144 },
			{ id: "relace/relace-search", contextWindow: 256000 },
			{ id: "z-ai/glm-4.6v", contextWindow: 131072 },
			{ id: "openrouter/bodybuilder", contextWindow: 128000 },
			{ id: "openai/gpt-5.1-codex-max", contextWindow: 400000 },
			{ id: "amazon/nova-2-lite-v1", contextWindow: 1000000 },
			{ id: "mistralai/ministral-14b-2512", contextWindow: 262144 },
			{ id: "mistralai/ministral-8b-2512", contextWindow: 262144 },
			{ id: "mistralai/ministral-8b-2512:batch", contextWindow: 262144 },
			{ id: "mistralai/ministral-3b-2512", contextWindow: 131072 },
			{ id: "mistralai/mistral-large-2512", contextWindow: 262144 },
			{ id: "mistralai/mistral-large-2512:batch", contextWindow: 262144 },
			{ id: "deepseek/deepseek-v3.2", contextWindow: 163840 },
			{ id: "anthropic/claude-opus-4.5", contextWindow: 200000 },
			{ id: "anthropic/claude-opus-4.5:batch", contextWindow: 200000 },
			{ id: "google/gemini-3-pro-image-preview", contextWindow: 65536 },
			{ id: "openai/gpt-5.1", contextWindow: 400000 },
			{ id: "openai/gpt-5.1:batch", contextWindow: 400000 },
			{ id: "openai/gpt-5.1-codex", contextWindow: 400000 },
			{ id: "openai/gpt-5.1-codex-mini", contextWindow: 400000 },
			{ id: "moonshotai/kimi-k2-thinking", contextWindow: 262144 },
			{ id: "amazon/nova-premier-v1", contextWindow: 1000000 },
			{ id: "perplexity/sonar-pro-search", contextWindow: 200000 },
			{ id: "mistralai/voxtral-small-24b-2507", contextWindow: 32768 },
			{ id: "openai/gpt-oss-safeguard-20b", contextWindow: 131072 },
			{ id: "minimax/minimax-m2", contextWindow: 204800 },
			{ id: "ibm-granite/granite-4.0-h-micro", contextWindow: 131000 },
			{ id: "openai/gpt-5-image-mini", contextWindow: 400000 },
			{ id: "anthropic/claude-haiku-4.5", contextWindow: 200000 },
			{ id: "anthropic/claude-haiku-4.5:batch", contextWindow: 200000 },
			{ id: "qwen/qwen3-vl-8b-instruct", contextWindow: 262144 },
			{ id: "openai/gpt-5-image", contextWindow: 400000 },
			{ id: "google/gemini-2.5-flash-image", contextWindow: 32768 },
			{ id: "qwen/qwen3-vl-30b-a3b-thinking", contextWindow: 262144 },
			{ id: "qwen/qwen3-vl-30b-a3b-instruct", contextWindow: 262144 },
			{ id: "openai/gpt-5-pro", contextWindow: 400000 },
			{ id: "openai/gpt-5-pro:batch", contextWindow: 400000 },
			{ id: "z-ai/glm-4.6", contextWindow: 204800 },
			{ id: "anthropic/claude-sonnet-4.5", contextWindow: 1000000 },
			{ id: "anthropic/claude-sonnet-4.5:batch", contextWindow: 1000000 },
			{ id: "deepseek/deepseek-v3.2-exp", contextWindow: 163840 },
			{ id: "thedrummer/cydonia-24b-v4.1", contextWindow: 131072 },
			{ id: "relace/relace-apply-3", contextWindow: 256000 },
			{ id: "qwen/qwen3-vl-235b-a22b-instruct", contextWindow: 262144 },
			{ id: "deepseek/deepseek-v3.1-terminus", contextWindow: 163840 },
			{ id: "qwen/qwen3-coder-flash", contextWindow: 1000000 },
			{ id: "qwen/qwen3-next-80b-a3b-thinking", contextWindow: 262144 },
			{ id: "qwen/qwen3-next-80b-a3b-instruct", contextWindow: 262144 },
			{ id: "moonshotai/kimi-k2-0905", contextWindow: 262144 },
			{ id: "nousresearch/hermes-4-405b", contextWindow: 131072 },
			{ id: "deepseek/deepseek-chat-v3.1", contextWindow: 163840 },
			{ id: "mistralai/mistral-medium-3.1", contextWindow: 131072 },
			{ id: "mistralai/mistral-medium-3.1:batch", contextWindow: 131072 },
			{ id: "z-ai/glm-4.5v", contextWindow: 65536 },
			{ id: "openai/gpt-5", contextWindow: 400000 },
			{ id: "openai/gpt-5:batch", contextWindow: 400000 },
			{ id: "openai/gpt-5-mini", contextWindow: 400000 },
			{ id: "openai/gpt-5-mini:batch", contextWindow: 400000 },
			{ id: "openai/gpt-5-nano", contextWindow: 400000 },
			{ id: "openai/gpt-5-nano:batch", contextWindow: 400000 },
			{ id: "openai/gpt-oss-120b", contextWindow: 131072 },
			{ id: "openai/gpt-oss-120b:batch", contextWindow: 131072 },
			{ id: "openai/gpt-oss-20b", contextWindow: 131072 },
			{ id: "openai/gpt-oss-20b:batch", contextWindow: 131072 },
			{ id: "anthropic/claude-opus-4.1", contextWindow: 200000 },
			{ id: "anthropic/claude-opus-4.1:batch", contextWindow: 200000 },
			{ id: "mistralai/codestral-2508", contextWindow: 256000 },
			{ id: "mistralai/codestral-2508:batch", contextWindow: 256000 },
			{ id: "qwen/qwen3-coder-30b-a3b-instruct", contextWindow: 262144 },
			{ id: "qwen/qwen3-30b-a3b-instruct-2507", contextWindow: 262144 },
			{ id: "z-ai/glm-4.5", contextWindow: 131072 },
			{ id: "z-ai/glm-4.5-air", contextWindow: 131072 },
			{ id: "qwen/qwen3-235b-a22b-thinking-2507", contextWindow: 128000 },
			{ id: "qwen/qwen3-coder", contextWindow: 262144 },
			{ id: "bytedance/ui-tars-1.5-7b", contextWindow: 128000 },
			{ id: "google/gemini-2.5-flash-lite", contextWindow: 1048576 },
			{ id: "google/gemini-2.5-flash-lite:batch", contextWindow: 1048576 },
			{ id: "qwen/qwen3-235b-a22b-2507", contextWindow: 262144 },
			{ id: "moonshotai/kimi-k2", contextWindow: 131072 },
			{ id: "cognitivecomputations/dolphin-mistral-24b-venice-edition", contextWindow: 128000 },
			{ id: "tencent/hunyuan-a13b-instruct", contextWindow: 131072 },
			{ id: "morph/morph-v3-large", contextWindow: 262144 },
			{ id: "morph/morph-v3-fast", contextWindow: 262144 },
			{ id: "mistralai/mistral-small-3.2-24b-instruct", contextWindow: 256000 },
			{ id: "minimax/minimax-m1", contextWindow: 1000000 },
			{ id: "google/gemini-2.5-flash", contextWindow: 1048576 },
			{ id: "google/gemini-2.5-flash:batch", contextWindow: 1048576 },
			{ id: "google/gemini-2.5-pro", contextWindow: 1048576 },
			{ id: "google/gemini-2.5-pro:batch", contextWindow: 1048576 },
			{ id: "openai/o3-pro", contextWindow: 200000 },
			{ id: "google/gemini-2.5-pro-preview", contextWindow: 1048576 },
			{ id: "deepseek/deepseek-r1-0528", contextWindow: 163840 },
			{ id: "mistralai/mistral-medium-3", contextWindow: 131072 },
			{ id: "meta-llama/llama-guard-4-12b", contextWindow: 163840 },
			{ id: "qwen/qwen3-30b-a3b", contextWindow: 40960 },
			{ id: "qwen/qwen3-14b", contextWindow: 40960 },
			{ id: "qwen/qwen3-32b", contextWindow: 131072 },
			{ id: "openai/o4-mini-high", contextWindow: 200000 },
			{ id: "openai/o3", contextWindow: 200000 },
			{ id: "openai/o3:batch", contextWindow: 200000 },
			{ id: "openai/o4-mini", contextWindow: 200000 },
			{ id: "openai/o4-mini:batch", contextWindow: 200000 },
			{ id: "openai/gpt-4.1", contextWindow: 1047576 },
			{ id: "openai/gpt-4.1:batch", contextWindow: 1047576 },
			{ id: "openai/gpt-4.1-mini", contextWindow: 1047576 },
			{ id: "openai/gpt-4.1-mini:batch", contextWindow: 1047576 },
			{ id: "openai/gpt-4.1-nano", contextWindow: 1047576 },
			{ id: "openai/gpt-4.1-nano:batch", contextWindow: 1047576 },
			{ id: "meta-llama/llama-4-maverick", contextWindow: 524288 },
			{ id: "meta-llama/llama-4-scout", contextWindow: 1310720 },
			{ id: "deepseek/deepseek-chat-v3-0324", contextWindow: 163840 },
			{ id: "openai/o1-pro", contextWindow: 200000 },
			{ id: "mistralai/mistral-small-3.1-24b-instruct", contextWindow: 128000 },
			{ id: "google/gemma-3-4b-it", contextWindow: 131072 },
			{ id: "google/gemma-3-12b-it", contextWindow: 131072 },
			{ id: "cohere/command-a", contextWindow: 256000 },
			{ id: "rekaai/reka-flash-3", contextWindow: 65536 },
			{ id: "google/gemma-3-27b-it", contextWindow: 131072 },
			{ id: "thedrummer/skyfall-36b-v2", contextWindow: 32768 },
			{ id: "perplexity/sonar-reasoning-pro", contextWindow: 128000 },
			{ id: "perplexity/sonar-pro", contextWindow: 200000 },
			{ id: "perplexity/sonar-deep-research", contextWindow: 128000 },
			{ id: "mistralai/mistral-saba", contextWindow: 32768 },
			{ id: "openai/o3-mini-high", contextWindow: 200000 },
			{ id: "aion-labs/aion-rp-llama-3.1-8b", contextWindow: 32768 },
			{ id: "qwen/qwen2.5-vl-72b-instruct", contextWindow: 128000 },
			{ id: "qwen/qwen-plus", contextWindow: 1000000 },
			{ id: "openai/o3-mini", contextWindow: 200000 },
			{ id: "openai/o3-mini:batch", contextWindow: 200000 },
			{ id: "mistralai/mistral-small-24b-instruct-2501", contextWindow: 32768 },
			{ id: "perplexity/sonar", contextWindow: 127072 },
			{ id: "minimax/minimax-01", contextWindow: 1000192 },
			{ id: "microsoft/phi-4", contextWindow: 16384 },
			{ id: "deepseek/deepseek-chat", contextWindow: 163840 },
			{ id: "openai/o1", contextWindow: 200000 },
			{ id: "cohere/command-r7b-12-2024", contextWindow: 128000 },
			{ id: "meta-llama/llama-3.3-70b-instruct", contextWindow: 131072 },
			{ id: "amazon/nova-lite-v1", contextWindow: 300000 },
			{ id: "amazon/nova-micro-v1", contextWindow: 128000 },
			{ id: "amazon/nova-pro-v1", contextWindow: 300000 },
			{ id: "openai/gpt-4o-2024-11-20", contextWindow: 128000 },
			{ id: "mistralai/mistral-large-2407", contextWindow: 131072 },
			{ id: "qwen/qwen-2.5-coder-32b-instruct", contextWindow: 32768 },
			{ id: "thedrummer/unslopnemo-12b", contextWindow: 1024000 },
			{ id: "anthracite-org/magnum-v4-72b", contextWindow: 32768 },
			{ id: "qwen/qwen-2.5-7b-instruct", contextWindow: 32768 },
			{ id: "meta-llama/llama-3.2-1b-instruct", contextWindow: 60000 },
			{ id: "meta-llama/llama-3.2-3b-instruct", contextWindow: 131072 },
			{ id: "qwen/qwen-2.5-72b-instruct", contextWindow: 32768 },
			{ id: "cohere/command-r-08-2024", contextWindow: 128000 },
			{ id: "cohere/command-r-plus-08-2024", contextWindow: 128000 },
			{ id: "sao10k/l3.1-euryale-70b", contextWindow: 131072 },
			{ id: "nousresearch/hermes-3-llama-3.1-70b", contextWindow: 131072 },
			{ id: "nousresearch/hermes-3-llama-3.1-405b", contextWindow: 131072 },
			{ id: "sao10k/l3-lunaris-8b", contextWindow: 8192 },
			{ id: "openai/gpt-4o-2024-08-06", contextWindow: 128000 },
			{ id: "meta-llama/llama-3.1-70b-instruct", contextWindow: 131072 },
			{ id: "meta-llama/llama-3.1-8b-instruct", contextWindow: 131072 },
			{ id: "mistralai/mistral-nemo", contextWindow: 131072 },
			{ id: "openai/gpt-4o-mini", contextWindow: 128000 },
			{ id: "openai/gpt-4o-mini-2024-07-18", contextWindow: 128000 },
			{ id: "openai/gpt-4o-mini:batch", contextWindow: 128000 },
			{ id: "google/gemma-2-27b-it", contextWindow: 8192 },
			{ id: "openai/gpt-4o", contextWindow: 128000 },
			{ id: "openai/gpt-4o-2024-05-13", contextWindow: 128000 },
			{ id: "openai/gpt-4o:batch", contextWindow: 128000 },
			{ id: "mistralai/mixtral-8x22b-instruct", contextWindow: 65536 },
			{ id: "openai/gpt-4-turbo", contextWindow: 128000 },
			{ id: "openai/gpt-4-turbo:batch", contextWindow: 128000 },
			{ id: "mistralai/mistral-large", contextWindow: 128000 },
			{ id: "openai/gpt-3.5-turbo-0613", contextWindow: 4095 },
			{ id: "openrouter/auto", contextWindow: 2000000 },
			{ id: "openai/gpt-3.5-turbo-instruct", contextWindow: 4095 },
			{ id: "openai/gpt-3.5-turbo-16k", contextWindow: 16385 },
			{ id: "mancer/weaver", contextWindow: 8000 },
			{ id: "undi95/remm-slerp-l2-13b", contextWindow: 6144 },
			{ id: "gryphe/mythomax-l2-13b", contextWindow: 8192 },
			{ id: "openai/gpt-3.5-turbo", contextWindow: 16385 },
			{ id: "openai/gpt-3.5-turbo:batch", contextWindow: 16385 },
			{ id: "openai/gpt-4", contextWindow: 8191 },

		],
	},
	{
		name: "Mistral",
		baseUrl: "https://api.mistral.ai",
		keysUrl: "https://console.mistral.ai/api-keys",
		apiFormat: "openai",
		models: [
			{ id: "mistral-large-4", contextWindow: 1048576, priceIn: 680.0, priceOut: 2090.0  },
			{ id: "mistral-medium-latest", contextWindow: 262144, priceIn: 1500.0, priceOut: 7500.0  },
			{ id: "mistral-small-latest", contextWindow: 262144, priceIn: 150.0, priceOut: 600.0  },
			{ id: "codestral-latest", contextWindow: 256000, priceIn: 300.0, priceOut: 900.0  },
			{ id: "magistral-medium-latest", contextWindow: 262144, priceIn: 2000.0, priceOut: 5000.0  },

		],
	},
	{
		name: "DeepSeek",
		baseUrl: "https://api.deepseek.com",
		keysUrl: "https://platform.deepseek.com/api_keys",
		apiFormat: "openai",
		models: [
			{ id: "deepseek-flash", contextWindow: 1000000, priceIn: 150.0, priceOut: 600.0 },
			{ id: "deepseek-v4-pro", contextWindow: 1000000, priceIn: 1320.0, priceOut: 3960.0  },

		],
	},
	{
		name: "Groq",
		baseUrl: "https://api.groq.com/openai",
		keysUrl: "https://console.groq.com/keys",
		apiFormat: "openai",
		models: [
			{ id: "whisper-large-v3", contextWindow: 0 },
			{ id: "llama-3.3-70b-versatile", contextWindow: 131072 },
			{ id: "llama-3.1-8b-instant", contextWindow: 131072 },
			{ id: "whisper-large-v3-turbo", contextWindow: 0 },
			{ id: "allam-2-7b", contextWindow: 4096 },
			{ id: "qwen/qwen3.6-27b", contextWindow: 131072 },
			{ id: "qwen/qwen3.8-27b", contextWindow: 131042 },
			{ id: "meta-llama/llama-prompt-guard-2-22m", contextWindow: 512 },
			{ id: "meta-llama/llama-prompt-guard-2-86m", contextWindow: 512 },
			{ id: "openai/gpt-oss-safeguard-20b", contextWindow: 131072 },
			{ id: "openai/gpt-oss-20b", contextWindow: 131072 },
			{ id: "openai/gpt-oss-120b", contextWindow: 131072 },
			{ id: "groq/compound-mini", contextWindow: 131072 },
			{ id: "groq/compound", contextWindow: 131072 },
			{ id: "canopylabs/orpheus-arabic-saudi", contextWindow: 4000 },
			{ id: "canopylabs/orpheus-v1-english", contextWindow: 4000 },

		],
	},
	{
		name: "Qwen",
		baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode",
		keysUrl: "https://bailian.console.alibabacloud.com/?apiKey=#!/api-key",
		apiFormat: "openai",
		models: [
			{ id: "qwen3-max", contextWindow: 262144 },
			{ id: "qwen3-coder-plus", contextWindow: 1048576 },
			{ id: "qwen-plus", contextWindow: 131072 },
			{ id: "qwen-turbo", contextWindow: 1048576 },
			{ id: "qwen3-vl-plus", contextWindow: 131072 },
		],
	},
	{
		name: "Qwen CN",
		baseUrl: "https://dashscope.aliyuncs.com/compatible-mode",
		keysUrl: "https://bailian.console.aliyun.com/?apiKey=#!/api-key",
		apiFormat: "openai",
		models: [
			{ id: "qwen3-max", contextWindow: 262144 },
			{ id: "qwen3-coder-plus", contextWindow: 1048576 },
			{ id: "qwen-plus", contextWindow: 131072 },
			{ id: "qwen-turbo", contextWindow: 1048576 },
			{ id: "qwen3-vl-plus", contextWindow: 131072 },
		],
	},
	{
		name: "Qwen Token Plan",
		baseUrl: "https://portal.qwen.ai/v1",
		keysUrl: "https://chat.qwen.ai",
		apiFormat: "openai",
		models: [
			{ id: "qwen3-coder-plus", contextWindow: 1048576 },
			{ id: "qwen3-max", contextWindow: 262144 },
		],
	},
	{
		name: "Z.AI",
		// Standard pay-as-you-go endpoint: full chat URL is
		// …/api/paas/v4/chat/completions — no "/v1" segment, hence wirePath.
		// (The GLM Coding Plan has its own endpoint + entry below.)
		baseUrl: "https://api.z.ai/api/paas/v4",
		keysUrl: "https://z.ai/manage-apikey/apikey-list",
		wirePath: "/chat/completions",
		apiFormat: "openai",
		models: [
			{ id: "glm-5.3", contextWindow: 1000000, priceIn: 1400.0, priceOut: 4400.0  },
			{ id: "glm-5.3-flash", contextWindow: 1000000, priceIn: 150.0, priceOut: 500.0  },
			{ id: "glm-5.2", contextWindow: 1000000, priceIn: 1400.0, priceOut: 4400.0  },
			{ id: "glm-4.7-flash", contextWindow: 200000  },
			{ id: "glm-4.6v", contextWindow: 128000, priceIn: 300.0, priceOut: 900.0  },

		],
	},
	{
		name: "Z.AI CN",
		// 智谱 BigModel standard pay-as-you-go endpoint on the mainland host:
		// full chat URL is …/api/paas/v4/chat/completions.
		baseUrl: "https://open.bigmodel.cn/api/paas/v4",
		keysUrl: "https://open.bigmodel.cn/usercenter/apikeys",
		wirePath: "/chat/completions",
		apiFormat: "openai",
		models: [
			{ id: "glm-5.2", contextWindow: 1000000 },
			{ id: "glm-5-turbo", contextWindow: 200000 },
			{ id: "glm-4.7", contextWindow: 204800 },
		],
	},
	{
		name: "Z.AI Coding",
		// GLM Coding Plan (international) endpoint: full chat URL is
		// …/api/coding/paas/v4/chat/completions. Only Coding Plan keys work
		// here — a standard API key gets 401 (use the Z.AI entry instead).
		baseUrl: "https://api.z.ai/api/coding/paas/v4",
		wirePath: "/chat/completions",
		apiFormat: "openai",
		models: [
			{ id: "glm-5.2", contextWindow: 1000000 },
			{ id: "glm-5-turbo", contextWindow: 200000 },
			{ id: "glm-4.7", contextWindow: 204800 },
		],
	},
	{
		name: "Z.AI Coding CN",
		// GLM Coding Plan endpoint on the mainland host (智谱), OpenAI wire
		// format: full chat URL is …/api/coding/paas/v4/chat/completions.
		// Coding Plan keys only. Deliberately NOT the /api/anthropic host
		// from the Claude Code docs — that route skips CORS preflight
		// headers, so the renderer's fetch can never call it from inside
		// Obsidian (curl works, the app doesn't). Coding Plan keys also
		// authorize here (verified live).
		baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
		wirePath: "/chat/completions",
		apiFormat: "openai",
		models: [
			{ id: "glm-5.2", contextWindow: 1000000 },
			{ id: "glm-5-turbo", contextWindow: 200000 },
			{ id: "glm-4.7", contextWindow: 204800 },
		],
	},
	{
		name: "MiniMax",
		baseUrl: "https://api.minimax.io/anthropic",
		keysUrl: "https://platform.minimax.io/user-center/user/api-key",
		apiFormat: "anthropic",
		models: [
			{ id: "MiniMax-M3.1-Flash", contextWindow: 1000000 },
			{ id: "MiniMax-M3", contextWindow: 1000000, priceIn: 300.0, priceOut: 1200.0  },

		],
	},
	{
		name: "MiniMax CN",
		baseUrl: "https://api.minimaxi.com/anthropic",
		keysUrl: "https://platform.minimaxi.com/user-center/user/api-key",
		apiFormat: "anthropic",
		models: [
			{ id: "MiniMax-M3.1-Flash", contextWindow: 1000000 },
			{ id: "MiniMax-M3", contextWindow: 1000000, priceIn: 300.0, priceOut: 1200.0  },

		],
	},
	{
		name: "Moonshot",
		baseUrl: "https://api.moonshot.ai",
		keysUrl: "https://platform.moonshot.ai/console/api-keys",
		apiFormat: "openai",
		models: [
			{ id: "kimi-k3", contextWindow: 1048576, priceIn: 3000.0, priceOut: 15000.0  },
			{ id: "kimi-k2.7-code", contextWindow: 262144, priceIn: 950.0, priceOut: 4000.0  },
			{ id: "kimi-k2.7-code-highspeed", contextWindow: 262144, priceIn: 1900.0, priceOut: 8000.0  },
			{ id: "kimi-k2.6", contextWindow: 262144, priceIn: 950.0, priceOut: 4000.0  },

		],
	},
	{
		name: "Moonshot CN",
		baseUrl: "https://api.moonshot.cn",
		keysUrl: "https://platform.moonshot.cn/console/api-keys",
		apiFormat: "openai",
		models: [
			{ id: "kimi-k3", contextWindow: 1048576, priceIn: 3000.0, priceOut: 15000.0  },
			{ id: "kimi-k2.7-code", contextWindow: 262144, priceIn: 950.0, priceOut: 4000.0  },
			{ id: "kimi-k2.7-code-highspeed", contextWindow: 262144, priceIn: 1900.0, priceOut: 8000.0  },
			{ id: "kimi-k2.6", contextWindow: 262144, priceIn: 950.0, priceOut: 4000.0  },

		],
	},
	{
		name: "Kimi For Coding",
		baseUrl: "https://api.kimi.com/coding/v1",
		keysUrl: "https://www.kimi.com/code",
		apiFormat: "openai",
		models: [
			{ id: "kimi-k2.7-code", contextWindow: 262144, priceIn: 950.0, priceOut: 4000.0  },
			{ id: "kimi-k2.7-code-highspeed", contextWindow: 262144, priceIn: 1900.0, priceOut: 8000.0  },
		],
	},
	{
		name: "Siliconflow",
		baseUrl: "https://api.siliconflow.cn",
		keysUrl: "https://cloud.siliconflow.cn/account/ak",
		apiFormat: "openai",
		models: [
			{ id: "nex-agi/Nex-N2-Pro", contextWindow: 262144 },
			{ id: "Qwen/Qwen2.5-72B-Instruct", contextWindow: 33000 },
			{ id: "Qwen/Qwen3-8B", contextWindow: 131000 },
			{ id: "Qwen/Qwen3.6-35B-A3B", contextWindow: 262144 },
			{ id: "Qwen/Qwen3.5-35B-A3B", contextWindow: 262144 },
			{ id: "Qwen/Qwen3.8-2.4T-A95B", contextWindow: 1049000 },
			{ id: "Qwen/Qwen3.5-122B-A10B", contextWindow: 262144 },
			{ id: "Qwen/Qwen3.6-27B", contextWindow: 262144 },
			{ id: "Qwen/Qwen3.5-27B", contextWindow: 262144 },
			{ id: "Qwen/Qwen3-32B", contextWindow: 131000 },
			{ id: "Qwen/Qwen3.5-397B-A17B", contextWindow: 262144 },
			{ id: "Qwen/Qwen3-Coder-480B-A35B-Instruct", contextWindow: 262000 },
			{ id: "Qwen/Qwen3-VL-8B-Instruct", contextWindow: 262000 },
			{ id: "Qwen/Qwen3-30B-A3B-Instruct-2507", contextWindow: 262000 },
			{ id: "Qwen/Qwen3-Coder-30B-A3B-Instruct", contextWindow: 262000 },
			{ id: "Qwen/Qwen2.5-7B-Instruct", contextWindow: 33000 },
			{ id: "Qwen/Qwen3-VL-32B-Thinking", contextWindow: 262000 },
			{ id: "Qwen/Qwen3-VL-30B-A3B-Instruct", contextWindow: 262000 },
			{ id: "Qwen/Qwen3-VL-30B-A3B-Thinking", contextWindow: 262000 },
			{ id: "Qwen/Qwen3.5-9B", contextWindow: 262144 },
			{ id: "Qwen/Qwen3-14B", contextWindow: 131000 },
			{ id: "Qwen/Qwen3-VL-32B-Instruct", contextWindow: 262000 },
			{ id: "deepseek-ai/DeepSeek-V4-Pro", contextWindow: 1000000 },
			{ id: "deepseek-ai/DeepSeek-V3", contextWindow: 164000 },
			{ id: "deepseek-ai/DeepSeek-V3.1", contextWindow: 164000 },
			{ id: "deepseek-ai/DeepSeek-V4-Flash-Vision-Exp", contextWindow: 1000000 },
			{ id: "deepseek-ai/DeepSeek-V4-Flash-0731", contextWindow: 1000000 },
			{ id: "deepseek-ai/DeepSeek-V3.2-Exp", contextWindow: 164000 },
			{ id: "deepseek-ai/DeepSeek-V3.2", contextWindow: 164000 },
			{ id: "deepseek-ai/DeepSeek-V4-Pro-0813", contextWindow: 1000000 },
			{ id: "deepseek-ai/DeepSeek-V4-Flash", contextWindow: 1000000 },
			{ id: "deepseek-ai/DeepSeek-V3.1-Terminus", contextWindow: 164000 },
			{ id: "deepseek-ai/DeepSeek-R1", contextWindow: 164000 },
			{ id: "MiniMaxAI/MiniMax-M2.5", contextWindow: 197000 },
			{ id: "MiniMaxAI/MiniMax-M3", contextWindow: 1048576 },
			{ id: "tencent/Hy3", contextWindow: 262144 },
			{ id: "tencent/Hunyuan-A13B-Instruct", contextWindow: 131000 },
			{ id: "stepfun-ai/Step-3.5-Flash", contextWindow: 262000 },
			{ id: "moonshotai/Kimi-K3", contextWindow: 1048576 },
			{ id: "moonshotai/Kimi-K2.5", contextWindow: 262000 },
			{ id: "moonshotai/Kimi-K2.6", contextWindow: 262000 },
			{ id: "moonshotai/Kimi-K2.7-Code", contextWindow: 262144 },
			{ id: "openai/gpt-oss-20b", contextWindow: 131000 },
			{ id: "openai/gpt-oss-120b", contextWindow: 131000 },
			{ id: "zai-org/GLM-5.3-Flash", contextWindow: 1049000 },
			{ id: "zai-org/GLM-5.3", contextWindow: 1049000 },
			{ id: "zai-org/GLM-5V-Turbo", contextWindow: 200000 },
			{ id: "zai-org/GLM-5", contextWindow: 205000 },
			{ id: "zai-org/GLM-5.1", contextWindow: 205000 },
			{ id: "zai-org/GLM-5.2", contextWindow: 1049000 },
			{ id: "zai-org/GLM-4.5-Air", contextWindow: 131000 },
			{ id: "google/gemma-4-31B-it", contextWindow: 262144 },
			{ id: "google/gemma-4-26B-A4B-it", contextWindow: 262144 },
			{ id: "google/gemma-4-12B-it", contextWindow: 262144 },
			{ id: "meituan-longcat/LongCat-2.0", contextWindow: 1049000 },
			{ id: "inclusionAI/Ling-flash-2.0", contextWindow: 131000 },
			{ id: "ByteDance-Seed/Seed-OSS-36B-Instruct", contextWindow: 262000 },

		],
	},
	{
		name: "Xiaomi",
		baseUrl: "https://api.xiaomimimo.com",
		apiFormat: "openai",
		models: [
			{ id: "mimo-v2.6-pro", contextWindow: 1048576, priceIn: 435.0, priceOut: 870.0  },
			{ id: "mimo-v2.6-flash", contextWindow: 1048576, priceIn: 140.0, priceOut: 280.0  },
			{ id: "mimo-v2.6-pro-ultraspeed", contextWindow: 1048576, priceIn: 4350.0, priceOut: 8700.0  },

		],
	},
	{
		name: "Xiaomi Token Plan AMS",
		baseUrl: "https://token-plan-ams.xiaomimimo.com",
		apiFormat: "openai",
		models: [
			{ id: "mimo-v2.6-pro", contextWindow: 1048576, priceIn: 435.0, priceOut: 870.0  },

		],
	},
	{
		name: "Xiaomi Token Plan CN",
		baseUrl: "https://token-plan-cn.xiaomimimo.com",
		apiFormat: "openai",
		models: [
			{ id: "mimo-v2.6-pro", contextWindow: 1048576, priceIn: 435.0, priceOut: 870.0  },

		],
	},
	{
		name: "Xiaomi Token Plan SGP",
		baseUrl: "https://token-plan-sgp.xiaomimimo.com",
		apiFormat: "openai",
		models: [
			{ id: "mimo-v2.6-pro", contextWindow: 1048576, priceIn: 435.0, priceOut: 870.0  },

		],
	},
], false);

// ──── Embedding provider catalog ────
// 与对话目录（CHAT_CATALOG）刻意分开：这里只收录真实提供 embedding API 的
// 供应商（2026-10 调研），Anthropic / DeepSeek / Groq 这类 chat-only 的
// 不在列。baseUrl 约定与 embedding-client 一致：POST {baseUrl}/v1/embeddings
// （family 缺省按 siliconflow 处理，即通用 OpenAI 兼容路径）。模型为各家
// 嵌入端点的代表款，价格/维度见 2026-09 OpenRouter 嵌入选型指南与各家文档。
export const EMBEDDING_CATALOG: CatalogEntry[] = presets([
	{
		name: "Siliconflow",
		baseUrl: "https://api.siliconflow.cn",
		keysUrl: "https://cloud.siliconflow.cn/account/ak",
		apiFormat: "openai",
		models: [
			{ id: "BAAI/bge-m3", contextWindow: 8192, priceIn: 0.1, kind: "embedding" },
			{ id: "Pro/BAAI/bge-m3", contextWindow: 8192, priceIn: 0.28, kind: "embedding" },
			{ id: "Qwen/Qwen3-Embedding-8B", contextWindow: 32768, priceIn: 0.01, kind: "embedding" },
			{ id: "Qwen/Qwen3-Embedding-4B", contextWindow: 32768, priceIn: 0.02, kind: "embedding" },
		],
	},
	{
		name: "OpenAI",
		baseUrl: "https://api.openai.com",
		keysUrl: "https://platform.openai.com/api-keys",
		apiFormat: "openai",
		models: [
			{ id: "text-embedding-3-small", contextWindow: 8192, priceIn: 0.02, kind: "embedding" },
			{ id: "text-embedding-3-large", contextWindow: 8192, priceIn: 0.13, kind: "embedding" },
		],
	},
	{
		name: "Voyage AI",
		baseUrl: "https://api.voyageai.com",
		keysUrl: "https://dashboard.voyageai.com/api-keys",
		apiFormat: "openai",
		models: [
			{ id: "voyage-4-large", contextWindow: 32000, priceIn: 0.12, kind: "embedding" },
			{ id: "voyage-4", contextWindow: 32000, priceIn: 0.06, kind: "embedding" },
			{ id: "voyage-code-4", contextWindow: 32000, priceIn: 0.12, kind: "embedding" },
		],
	},
	{
		name: "OpenRouter",
		baseUrl: "https://openrouter.ai/api",
		keysUrl: "https://openrouter.ai/keys",
		apiFormat: "openai",
		models: [
			{ id: "openai/text-embedding-3-small", contextWindow: 8192, priceIn: 0.02, kind: "embedding" },
			{ id: "openai/text-embedding-3-large", contextWindow: 8192, priceIn: 0.13, kind: "embedding" },
			{ id: "qwen/qwen3-embedding-8b", contextWindow: 32768, priceIn: 0.01, kind: "embedding" },
			{ id: "baai/bge-m3", contextWindow: 8192, priceIn: 0.02, kind: "embedding" },
			{ id: "cohere/embed-v4.0", contextWindow: 128000, priceIn: 0.12, kind: "embedding" },
			{ id: "google/gemini-embedding-2", contextWindow: 8192, priceIn: 0.2, kind: "embedding" },
			{ id: "perplexity/pplx-embed-v1-0.6b", contextWindow: 32000, priceIn: 0.004, kind: "embedding" },
			{ id: "nvidia/nemotron-3-embed-1b:free", contextWindow: 32768, priceIn: 0, kind: "embedding" },
		],
	},
	{
		name: "Qwen CN",
		baseUrl: "https://dashscope.aliyuncs.com/compatible-mode",
		keysUrl: "https://bailian.console.aliyun.com/?apiKey=#!/api-key",
		apiFormat: "openai",
		models: [
			{ id: "text-embedding-v4", contextWindow: 8192, priceIn: 0.07, kind: "embedding" },
			{ id: "text-embedding-v3", contextWindow: 8192, priceIn: 0.1, kind: "embedding" },
		],
	},
	{
		name: "MiniMax CN",
		baseUrl: "https://api.minimax.chat",
		keysUrl: "https://platform.minimaxi.com/user-center/user/api-key",
		apiFormat: "openai",
		models: [
			{ id: "embo-01", contextWindow: 4096, kind: "embedding" },
		],
	},
	{
		name: "Mistral",
		baseUrl: "https://api.mistral.ai",
		keysUrl: "https://console.mistral.ai/api-keys",
		apiFormat: "openai",
		models: [
			{ id: "mistral-embed", contextWindow: 8192, kind: "embedding" },
		],
	},
	{
		name: "Hugging Face",
		baseUrl: "https://router.huggingface.co",
		apiFormat: "openai",
		models: [
			{ id: "BAAI/bge-m3", contextWindow: 8192, kind: "embedding" },
			{ id: "intfloat/multilingual-e5-large", contextWindow: 512, kind: "embedding" },
		],
	},
	{
		// Google 的 OpenAI 兼容层：嵌入端点在 .../v1beta/openai/embeddings
		//（没有 /v1 段），用 embedPath 覆盖默认路径。
		name: "Google",
		baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
		wirePath: "/chat/completions",
		embedPath: "/embeddings",
		keysUrl: "https://aistudio.google.com/apikey",
		apiFormat: "openai",
		models: [
			{ id: "gemini-embedding-001", contextWindow: 20000, priceIn: 0.15, kind: "embedding" },
			{ id: "gemini-embedding-2", contextWindow: 8192, kind: "embedding" },
		],
	},
	{
		// 本地运行时（隐私优先，无需 Key）：Ollama 的 OpenAI 兼容嵌入端点。
		name: "Ollama",
		baseUrl: "http://localhost:11434",
		keyOptional: true,
		apiFormat: "openai",
		models: [
			{ id: "nomic-embed-text", contextWindow: 8192, priceIn: 0, kind: "embedding" },
			{ id: "bge-m3", contextWindow: 8192, priceIn: 0, kind: "embedding" },
			{ id: "mxbai-embed-large", contextWindow: 512, priceIn: 0, kind: "embedding" },
		],
	},
	{
		name: "Jina",
		baseUrl: "https://api.jina.ai",
		keysUrl: "https://jina.ai/api-keys",
		apiFormat: "openai",
		models: [
			{ id: "jina-embeddings-v3", contextWindow: 8192, priceIn: 0.02, kind: "embedding" },
			{ id: "jina-embeddings-v4", contextWindow: 8192, priceIn: 0.02, kind: "embedding" },
		],
	},
], true);

// ──── Fetch available models ────

/** Catalog base URLs that shipped with a never-workable wire path in earlier
 *  releases, mapped to the corrected shape. Saved providers still carrying
 *  one of these exact strings are patched once on load — every string here
 *  404s on every request (or is still an unfilled "{placeholder}" template),
 *  so rewriting it cannot clobber a working customization. */
const LEGACY_CATALOG_BASES: Record<string, { apiBase: string; wirePath?: string; apiFormat?: "openai" | "anthropic" }> = {
	"https://bedrock-runtime.{region}.amazonaws.com":
		{ apiBase: "https://bedrock-runtime.{region}.amazonaws.com/openai" },
	"https://generativelanguage.googleapis.com/v1beta":
		{ apiBase: "https://generativelanguage.googleapis.com/v1beta/openai", wirePath: "/chat/completions" },
	"https://{region}-aiplatform.googleapis.com/v1beta":
		{ apiBase: "https://{region}-aiplatform.googleapis.com/v1/projects/{project}/locations/{region}/endpoints/openai",
			wirePath: "/chat/completions" },
	// Z.AI Coding CN: the Anthropic-wire host from the Claude Code docs
	// (…/api/anthropic) never answers CORS preflight, so it only works from
	// non-browser clients — in-app it must use the OpenAI-wire coding route
	// (preflight verified live). Saved providers on the anthropic base
	// migrate across; old coding-base entries get the wire path filled in.
	"https://api.z.ai/api/coding/paas/v4": { apiBase: "https://api.z.ai/api/coding/paas/v4", wirePath: "/chat/completions" },
	"https://open.bigmodel.cn/api/anthropic": { apiBase: "https://open.bigmodel.cn/api/coding/paas/v4", wirePath: "/chat/completions", apiFormat: "openai" },
	"https://open.bigmodel.cn/api/coding/paas/v4": { apiBase: "https://open.bigmodel.cn/api/coding/paas/v4", wirePath: "/chat/completions" },
	// Cloudflare AI Gateway: the unified compat route carries no "/v1" segment
	// after the gateway slug — saved catalog providers 404 without wirePath.
	"https://gateway.ai.cloudflare.com/v1/{account_id}/{gateway_slug}":
		{ apiBase: "https://gateway.ai.cloudflare.com/v1/{account_id}/{gateway_slug}", wirePath: "/compat/chat/completions" },
};

/** Apply the legacy catalog base fixes to the saved provider list. */
export function migrateLegacyCatalogBases(settings: SmartVaultSettings): void {
	for (const p of settings.providers ?? []) {
		const fix = LEGACY_CATALOG_BASES[p.apiBase.trim().replace(/\/+$/, "")];
		if (!fix) continue;
		p.apiBase = fix.apiBase;
		if (fix.wirePath !== undefined) {
			p.wirePath = fix.wirePath;
		} else if (fix.apiFormat) {
			// Format switch (e.g. OpenAI → Anthropic wire): the old wire-path
			// override points at the dead route and cannot survive the move.
			p.wirePath = undefined;
		}
		if (fix.apiFormat) p.apiFormat = fix.apiFormat;
	}
}

/** Model kinds. Cost-conscious classification: rerank (and known embedding
 *  ids) come from keywords with zero requests; everything else is probed
 *  against the embedding endpoint only — a model that fails it is "unknown".
 *  Chat/speech/image/video/translation models are deliberately NOT probed or
 *  tagged, since a per-model chat probe is the expensive part. */
export type ModelKind = "embedding" | "chat" | "rerank" | "tts" | "asr" | "image" | "video" | "translate" | "unknown";

export interface FetchedModel {
	id: string;
	kind: ModelKind;
	/** Context window reported by the endpoint itself, when it carries one
	 *  (non-standard but common, e.g. OpenRouter's `context_length`). */
	contextWindow?: number;
}

/**
 * Keyword classification — zero network requests. Only rerank (and known
 * embedding ids) is unambiguous enough to tag from the id alone; speech,
 * image, video and translation models are deliberately left "unknown" (they
 * are not worth a per-model probe).
 */
function classifyById(modelId: string): ModelKind | null {
	const id = modelId.toLowerCase();
	if (/rerank/.test(id)) return "rerank";
	if (/(^|[^a-z])(bge|e5|gte)([^a-z]|$)|embedding|text-embedding/.test(id)) return "embedding";
	return null;
}

/** Response fields providers use to report a model's context window. The
 *  OpenAI-compatible `GET /models` spec only guarantees `id`, so these are
 *  best-effort grabs of the common spellings. */
const CONTEXT_FIELDS = [
	"context_length",
	"contextWindow",
	"context_window",
	"max_context_length",
	"max_input_tokens",
] as const;

/** Read a model entry's context window from the response, if present. */
function contextOf(entry: unknown): number | undefined {
	if (typeof entry !== "object" || entry === null) return undefined;
	const obj = entry as Record<string, unknown>;
	for (const field of CONTEXT_FIELDS) {
		const v = obj[field];
		if (typeof v === "number" && v > 0) return Math.floor(v);
		if (typeof v === "string") {
			const n = parseInt(v, 10);
			if (!isNaN(n) && n > 0) return n;
		}
	}
	return undefined;
}

/** Probe order: chat first (most models are chat, early exit), then
 *  embedding. Rerank is matched by keyword and never probed. */
const PROBE_ORDER: Array<"chat" | "embedding"> = ["chat", "embedding"];

/** Session cache of per-endpoint classification results (keyed by base URL)
 *  so re-opening the picker does not re-probe everything. Persisted across
 *  restarts through settings.modelKindCache. */
const classifyCache = new Map<string, Map<string, ModelKind>>();

type ProbeRoutes = Pick<ModelProvider, "wirePath" | "embedPath">;

/** Key 可用性裁决（用户报障 2026-11-13：Save&Test 通过但真聊 401——
 *  旧探测把「空 body POST 得到 400/422」当鉴权已过，可很多网关先校验
 *  请求体后校验 key，空 body 直接 400 根本没碰鉴权；公开 /models 不做
 *  鉴权同理不能作数）。发一个**最小合法 chat 请求**（max_tokens=1，
 *  成本 ≈ 几个 token）——200 = key 真可用；401/403 = 鉴权失败（definitive，
 *  带 provider 原始错误信息如「Authentication Fails …」）；其它状态
 *  （400/404/「Model disabled.」——候选模型本身不可用，用户报障同日）
 *  = 不定，由调用方换候选重试。返回 null 表示网络层失败（无法判定）。 */
async function probeChatRoute(
	url: string,
	apiKey: string,
	apiFormat: ChatApiFormat,
	modelId: string,
): Promise<{ ok: boolean; definitive: boolean; message: string } | null> {
	const headers: Record<string, string> = apiFormat === "anthropic"
		? { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" }
		: { ...goHeaders(url), Authorization: `Bearer ${apiKey}`, "content-type": "application/json" };
	const body = JSON.stringify({
		model: modelId,
		max_tokens: 1,
		messages: [{ role: "user", content: "hi" }],
	});
	try {
		const resp = await raceTimeout(requestUrl({ url, method: "POST", headers, body, throw: false }));
		const status = resp?.status ?? 0;
		let detail = "";
		try {
			const j = (resp?.json ?? {}) as { error?: { message?: string } | string; message?: string };
			detail = (typeof j.error === "string" ? j.error : j.error?.message) || j.message || "";
		} catch { /* 非 JSON 错误体 */ }
		const suffixMsg = detail ? ` · ${detail}` : ` · HTTP ${status}`;
		if (status === 200) {
			return { ok: true, definitive: true, message: t("mtDetectOkNoList") };
		}
		if (status === 401 || status === 403) {
			return { ok: false, definitive: true, message: `${t("mtDetectFail")}${suffixMsg}`.trim() };
		}
		return { ok: false, definitive: false, message: `${t("mtDetectFail")}${suffixMsg}`.trim() };
	} catch {
		return null;
	}
}

/** 纯嵌入供应商的 Key 探测（用户报障 2026-11-13：嵌入供应商没有 chat
 *  模型，chat 探测会打到随机/禁用模型上报「Model disabled.」）：对
 *  /embeddings 发最小请求（input 一个短串，成本 ≈ 几个 token）。判读
 *  与 probeChatRoute 相同：200 / 401·403 definitive / 其余不定。 */
async function probeEmbeddingsRoute(
	url: string,
	apiKey: string,
	modelId: string,
): Promise<{ ok: boolean; definitive: boolean; message: string } | null> {
	try {
		const resp = await raceTimeout(requestUrl({
			url,
			method: "POST",
			headers: { ...goHeaders(url), Authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
			body: JSON.stringify({ model: modelId, input: "hi" }),
			throw: false,
		}));
		const status = resp?.status ?? 0;
		let detail = "";
		try {
			const j = (resp?.json ?? {}) as { error?: { message?: string } | string; message?: string };
			detail = (typeof j.error === "string" ? j.error : j.error?.message) || j.message || "";
		} catch { /* 非 JSON 错误体 */ }
		const suffixMsg = detail ? ` · ${detail}` : ` · HTTP ${status}`;
		if (status === 200) {
			return { ok: true, definitive: true, message: t("mtDetectOkNoList") };
		}
		if (status === 401 || status === 403) {
			return { ok: false, definitive: true, message: `${t("mtDetectFail")}${suffixMsg}`.trim() };
		}
		return { ok: false, definitive: false, message: `${t("mtDetectFail")}${suffixMsg}`.trim() };
	} catch {
		return null;
	}
}

/** 无模型候选时的退路（空 body 探测）：只证明路由存在，**鉴权未验证**——
 *  「先 body 后鉴权」的网关 400 会假阳性，所以仅限没有探测模型的场合，
 *  且历史行为保留。 */
async function probeChatRouteNoModel(
	url: string,
	apiKey: string,
	apiFormat: ChatApiFormat,
): Promise<{ ok: boolean; message: string } | null> {
	const headers: Record<string, string> = apiFormat === "anthropic"
		? { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" }
		: { ...goHeaders(url), Authorization: `Bearer ${apiKey}`, "content-type": "application/json" };
	try {
		const resp = await raceTimeout(requestUrl({ url, method: "POST", headers, body: "{}", throw: false }));
		const status = resp?.status ?? 0;
		if (status === 401 || status === 403) {
			return { ok: false, message: `${t("mtDetectFail")} · HTTP ${status}` };
		}
		if (status >= 200 && status < 500 && status !== 404) {
			return { ok: true, message: `${t("mtDetectOkNoList")}（未验证鉴权）` };
		}
		return { ok: false, message: `${t("mtDetectFail")} · HTTP ${status}` };
	} catch {
		return null;
	}
}

/** Query an OpenAI/Anthropic-compatible endpoint for its model ids, keeping
 *  any context window the response reports per model. */
export async function fetchModelIds(
	base: string,
	apiKey: string,
	apiFormat: ChatApiFormat,
): Promise<Array<{ id: string; contextWindow?: number }>> {
	const url = modelsUrl(base);
	const headers: Record<string, string> = apiFormat === "anthropic"
		? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
		: apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
	const resp = await raceTimeout(requestUrl({ url, method: "GET", headers, throw: false }));
	if (!resp || resp.status !== 200) {
		const status = resp?.status ?? 0;
		throw new Error(`${t("fetchFailed")} (HTTP ${status})`);
	}
	const data = (resp.json as { data?: unknown })?.data;
	if (!Array.isArray(data)) return [];
	const out: Array<{ id: string; contextWindow?: number }> = [];
	for (const entry of data) {
		if (typeof entry !== "object" || entry === null) continue;
		const id = (entry as { id?: unknown }).id;
		if (typeof id !== "string" || id.length === 0) continue;
		const ctx = contextOf(entry);
		out.push(ctx === undefined ? { id } : { id, contextWindow: ctx });
	}
	return out;
}

/** Per-request timeout for classification probes: a hanging probe (server
 *  keeps the connection open) must not stall the whole sweep. */
const PROBE_TIMEOUT_MS = 10_000;

/** Resolve `null` when `p` does not settle within the probe timeout. The
 *  underlying request keeps running but its result is ignored. */
function raceTimeout<T>(p: Promise<T>): Promise<T | null> {
	return Promise.race([
		p,
		new Promise<null>((resolve) => window.setTimeout(() => resolve(null), PROBE_TIMEOUT_MS)),
	]);
}

/** Probe one endpoint family with a minimal request; 200 means the model is
 *  served there. A transport failure or timeout is treated as "no", never a
 *  throw. */
async function probeKind(
	base: string,
	apiKey: string,
	model: string,
	kind: "chat" | "embedding",
	routes: ProbeRoutes = {},
): Promise<boolean> {
	const url = kind === "chat" ? modelEndpoint(base, routes.wirePath, "/v1/chat/completions")
		: modelEndpoint(base, routes.embedPath, "/v1/embeddings");
	const body: unknown = kind === "chat"
		? { model, messages: [{ role: "user", content: "hi" }], max_tokens: 1 }
		: { model, input: "hi", encoding_format: "float" };
	try {
		const resp = await raceTimeout(requestUrl({
			url,
			method: "POST",
			headers: { ...goHeaders(url), Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
			body: JSON.stringify(body),
			throw: false,
		}));
		return (resp as { status?: number } | null)?.status === 200;
	} catch {
		return false;
	}
}

/** Probe a single model id against the endpoint (chat or embedding probe).
 *  Used by the guide's manual model-ID entry to validate before adding. */
export async function validateModelId(
	base: string,
	apiKey: string,
	apiFormat: ChatApiFormat,
	model: string,
	kind: "chat" | "embedding",
): Promise<boolean> {
	return probeKind(base, apiKey, model, kind);
}

/** Classify one model: keyword hint first (zero requests), then probe the
 *  chat and embedding endpoints with early exit on the first 200. */
async function classifyModel(
	base: string,
	apiKey: string,
	model: string,
	routes: ProbeRoutes,
): Promise<ModelKind> {
	const hinted = classifyById(model);
	if (hinted !== null) return hinted;
	for (const kind of PROBE_ORDER) {
		if (await probeKind(base, apiKey, model, kind, routes)) return kind;
	}
	return "unknown";
}

/** Run `fn` over items with at most `limit` concurrent executions. */
async function runPool<T>(
	items: readonly T[],
	limit: number,
	fn: (item: T) => Promise<void>,
): Promise<void> {
	let i = 0;
	const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
		while (i < items.length) {
			const item = items[i++];
			await fn(item);
		}
	});
	await Promise.all(workers);
}

/**
 * Fetch the endpoint's models live and classify each: rerank/embedding ids
 * come from keywords (zero requests); everything else is probed against the
 * chat and embedding endpoints (chat first, early exit) and tagged "unknown"
 * when neither answers. Results are session-cached AND persisted to
 * settings.modelKindCache (keyed by base URL — no credentials) so a restart
 * does not re-probe the same endpoint.
 * @param plugin - used for the persisted cache.
 * @param onProgress - called as classification advances; `model` is the
 *   freshly classified entry of this step (for incremental list rendering).
 */
export async function fetchAvailableModels(
	plugin: SmartVaultPlugin,
	baseUrl: string,
	apiKey: string,
	apiFormat: ChatApiFormat,
	onProgress?: (done: number, total: number, model?: FetchedModel) => void,
	routes: ProbeRoutes = {},
): Promise<FetchedModel[]> {
	const base = (baseUrl || "").trim().replace(/\/+$/, "");
	if (!base) throw new Error(t("fetchNeedsBaseUrl"));
	const entries = await fetchModelIds(base, apiKey, apiFormat);
	if (entries.length === 0) return [];
	// Anthropic-format providers serve chat models only — skip the probes.
	if (apiFormat === "anthropic") {
		const models = entries.map((e) => ({ id: e.id, kind: "chat" as const, ...(e.contextWindow === undefined ? {} : { contextWindow: e.contextWindow }) }));
		models.forEach((m, i) => onProgress?.(i + 1, models.length, m));
		return models;
	}
	const cacheKey = JSON.stringify([base, routes.wirePath, routes.embedPath]);
	let cache = classifyCache.get(cacheKey);
	if (!cache) {
		cache = new Map();
		classifyCache.set(cacheKey, cache);
		const saved = plugin.settings.modelKindCache?.[cacheKey];
		if (saved) {
			for (const [modelId, kind] of Object.entries(saved)) {
				cache.set(modelId, kind as ModelKind);
			}
		}
	}
	const results: FetchedModel[] = [];
	let done = 0;
	await runPool(entries, 4, async (e) => {
		let kind = cache.get(e.id);
		if (!kind) {
			kind = await classifyModel(base, apiKey, e.id, routes);
			cache.set(e.id, kind);
		}
		const model: FetchedModel = {
			id: e.id,
			kind,
			...(e.contextWindow === undefined ? {} : { contextWindow: e.contextWindow }),
		};
		results.push(model);
		done++;
		onProgress?.(done, entries.length, model);
	});
	// Persist the updated classification for this endpoint. "unknown" is NOT
	// persisted — it usually means a rate-limited/transient probe failure,
	// and caching it would hide the model from every later fetch. Skipping
	// it makes the next fetch re-probe those models.
	const savedObj: Record<string, string> = {};
	for (const [modelId, kind] of cache) {
		if (kind === "unknown") continue;
		savedObj[modelId] = kind;
	}
	plugin.settings.modelKindCache = { ...(plugin.settings.modelKindCache ?? {}), [cacheKey]: savedObj };
	void plugin.saveSettings();
	return results;
}

/** Modal hosting the "Add provider" (catalog) or "Add a custom provider"
 *  create card. Closes on cancel or after a provider is created. */
export class AddProviderModal extends Modal {
	private disposeEditor: (() => void) | null = null;

	constructor(
		app: App,
		private plugin: SmartVaultPlugin,
		private kind: "catalog" | "custom",
		private onCreated: (provider: ModelProvider) => void,
		private usage: "chat" | "embed" = "chat",
	) {
		super(app);
		this.modalEl.addClass("semlink-add-provider-modal");
		// The modal lives outside the settings pane, but its inner forms
		// reuse the `.smart-vault-settings .semlink-*` styles — scoping the
		// modal itself with the same class makes those selectors match.
		this.modalEl.addClass("smart-vault-settings");
	}

	onOpen() {
		this.titleEl.setText(this.kind === "catalog" ? t("pickProvider") : t("customTitle"));
		const { contentEl } = this;
		contentEl.empty();
		const opts = {
			onCancel: () => this.close(),
			onCreated: (provider: ModelProvider) => {
				this.close();
				this.onCreated(provider);
			},
		};
		if (this.kind === "catalog") {
			renderProviderCatalogGrid(contentEl, this.plugin, opts);
		} else {
			this.disposeEditor = renderCustomCard(contentEl, this.plugin, { ...opts, usage: this.usage });
		}
	}

	onClose() {
		this.disposeEditor?.();
		this.disposeEditor = null;
		this.contentEl.empty();
	}
}

/** Delete-confirmation modal for a chat provider. */
class DeleteProviderModal extends Modal {
	constructor(
		app: App,
		private displayName: string,
		private onConfirm: () => void,
	) {
		super(app);
		this.modalEl.addClass("semlink-delete-modal");
	}

	onOpen() {
		this.titleEl.setText(t("deleteTitle").replace("{provider}", this.displayName));
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createDiv({ cls: "semlink-delete-desc", text: t("deleteDescription") });
		new Setting(contentEl)
			.addButton((btn) => btn.setButtonText(t("cancel")).onClick(() => this.close()))
			.addButton((btn) => {
				btn.setButtonText(t("deleteConfirm"));
				markDestructive(btn).onClick(() => {
					this.close();
					this.onConfirm();
				});
			});
	}

	onClose() {
		this.contentEl.empty();
	}
}

// ──── Provider rows ────

/** API Key 配置弹窗（用户拍板参考 Cherry Configuration 流程）：空态时
 *  Key 行显示「添加 API 密钥」ghost 钮，点击进本弹窗；已配置时铅笔也
 *  进本弹窗改 Key。输入后出现 Cancel + Test & Save（空输入只有 Close，
 *  Cherry 同款）；Test & Save = 落盘 + 连通性测试（反馈在 Key 节状态行）。 */
export function openOcrKeyModal(app: App, provider: ModelProvider, model: string, save: () => Promise<void>): void {
	new KeyModal(app, {
		title: t("mtKeyModalTitle").replace("{name}", provider.name),
		initial: provider.apiKey ?? "",
		keysUrl: CHAT_CATALOG.find(entry => entry.name === provider.name)?.keysUrl,
		onTest: async key => await probeChatRoute(
			modelEndpoint(provider.apiBase, provider.wirePath, "/v1/chat/completions"), key, "openai", model,
		) ?? { ok: false, message: t("mtDetectFail") },
		onSubmit: key => {
			provider.apiKey = key;
			provider.curated = true;
			void save().catch(error => new Notice(String(error)));
		},
	}).open();
}

export class KeyModal extends Modal {
	/** 自绘 API 类型下拉的清理钩子（onOpen 注入，onClose 解绑文档监听）。 */
	private disposeFmtPop: (() => void) | null = null;

	constructor(
		app: App,
		private opts: {
			title: string;
			keysUrl?: string;
			initial: string;
			/** 连通性测试（弹窗内反馈；失败不落盘） */
			onTest: (key: string) => Promise<{ ok: boolean; message: string }>;
			/** 落盘回调：仅在测试通过后调用，写 live.apiKey 并触发行重渲染 */
			onSubmit: (key: string, okMessage: string) => void | Promise<void>;
			/** 高级选项初始值（API Type + 完整 Endpoint）——随弹窗渲染 */
			adv?: { apiFormat: ChatApiFormat; endpoint: string };
			/** API Type 变更：落盘并返回重算后的完整 Endpoint（弹窗内回显） */
			onFormatChange?: (fmt: ChatApiFormat) => string;
			/** Endpoint 编辑提交（change）：拆解为 base/wirePath 落盘 */
			onEndpointChange?: (raw: string) => void;
		},
	) {
		super(app);
		this.modalEl.addClass("semlink-provider-editor-modal");
		this.modalEl.addClass("smart-vault-settings");
		// Key 弹窗专属钩子：与 AddModelModal（共用 provider-editor-modal）
		// 区分，纵向节奏收紧规则只落在本弹窗（用户拍板"去掉输入框和异常
		// 提示之间的空行"）
		this.modalEl.addClass("semlink-key-modal");
	}

	onOpen() {
		this.titleEl.setText(this.opts.title);
		const { contentEl } = this;
		// 标签行：API Key + 取钥外链
		const labelRow = contentEl.createDiv({ cls: "semlink-mt-modal-keylabel" });
		labelRow.createDiv({ cls: "semlink-editor-field-label", text: t("apiKey") });
		if (this.opts.keysUrl) {
			const linkBtn = labelRow.createDiv({
				cls: "semlink-mt-config-link is-clickable",
				attr: { "aria-label": t("editorGetKey") },
			});
			setIcon(linkBtn, "external-link");
			linkBtn.addEventListener("click", () => window.open(this.opts.keysUrl));
		}
		const keyInput = contentEl.createEl("input", {
			cls: "semlink-editor-input",
			attr: { type: "password", placeholder: "sk-...", spellcheck: "false" },
		});
		keyInput.value = this.opts.initial;
		// 测试反馈行（用户拍板"提示应该放在窗口里面"）：绿=连通/红=失败，
		// :empty 时隐藏
		const status = contentEl.createDiv({ cls: "semlink-mt-config-status" });

		// 高级选项（用户拍板"Show advanced options 移动到这个弹窗里面"）：
		// 默认收起，展开为 API Type + Endpoint URL 两个字段
		if (this.opts.adv && this.opts.onFormatChange && this.opts.onEndpointChange) {
			const advHead = contentEl.createDiv({
				cls: "semlink-mt-config-advhead is-clickable",
				attr: { role: "button", tabindex: "0" },
			});
			const advChevron = advHead.createDiv({ cls: "semlink-mt-config-advchevron" });
			setIcon(advChevron, "chevron-right");
			const advLabel = advHead.createDiv({ cls: "semlink-mt-config-advlabel", text: t("editorAdvancedShow") });
			const advBody = contentEl.createDiv({ cls: "semlink-mt-config-advbody semlink-hidden" });
			advHead.addEventListener("click", () => {
				const show = advBody.hasClass("semlink-hidden");
				advBody.toggleClass("semlink-hidden", !show);
				setIcon(advChevron, show ? "chevron-down" : "chevron-right");
				advLabel.setText(t(show ? "editorAdvancedHide" : "editorAdvancedShow"));
			});
			advBody.createDiv({ cls: "semlink-mt-config-fieldlabel", text: t("chatApiFormat") });
			const fmtOptions: Array<{ value: ChatApiFormat; label: string }> = [
				{ value: "openai", label: "OpenAI" },
				{ value: "anthropic", label: "Anthropic" },
			];
			let curFmt = this.opts.adv.apiFormat;
			const fmtBtn = advBody.createDiv({ cls: "semlink-mt-config-selectbtn is-clickable", attr: { role: "button", tabindex: "0" } });
			const fmtLabel = fmtBtn.createSpan({ cls: "semlink-mt-config-selectbtn-label" });
			const fmtChevron = fmtBtn.createDiv({ cls: "semlink-mt-config-selectbtn-chevron" });
			setIcon(fmtChevron, "chevron-down");
			const renderFmt = (): void => {
				fmtLabel.setText(fmtOptions.find((o) => o.value === curFmt)?.label ?? "OpenAI");
			};
			renderFmt();
			// 自绘下拉面板（弃用 Obsidian Menu）：面板以触发钮为定位锚、
			// 宽度天然与钮一致（Menu.containerEl 拿不到时 minWidth 失效）；
			// 选中项用 accent 淡染高亮，不再打钩（用户拍板）
			let fmtPop: HTMLElement | null = null;
			const closeFmtPop = (): void => {
				fmtPop?.remove();
				fmtPop = null;
				document.removeEventListener("pointerdown", onDocFmt, true);
			};
			const onDocFmt = (evt: PointerEvent): void => {
				if (fmtPop && !fmtPop.contains(evt.target as Node) && !fmtBtn.contains(evt.target as Node)) closeFmtPop();
			};
			const toggleFmtPop = (): void => {
				if (fmtPop) {
					closeFmtPop();
					return;
				}
				// 面板挂进触发钮内部（fmtBtn 已 relative）：absolute 的
				// top/left/right 相对钮身——挂在 advBody 下时定位祖先会一路
				// 上溯到弹窗容器，top:100% 把面板排到弹窗外（不可见的病根）。
				// 面板内的点击已 stopPropagation，不会误触钮的开关。
				const pop = fmtBtn.createDiv({ cls: "semlink-mt-select-pop" });
				for (const o of fmtOptions) {
					const item = pop.createDiv({
						cls: `semlink-mt-select-pop-item${o.value === curFmt ? " is-active" : ""}`,
						attr: { role: "option", tabindex: "0" },
					});
					item.setText(o.label);
					item.addEventListener("click", (e) => {
						e.stopPropagation();
						if (o.value !== curFmt) {
							curFmt = o.value;
							addrInput.value = this.opts.onFormatChange!(o.value);
							renderFmt();
						}
						closeFmtPop();
					});
				}
				fmtPop = pop;
				document.addEventListener("pointerdown", onDocFmt, true);
			};
			// 弹窗关闭时解绑文档级监听（onClose 走这里）
			this.disposeFmtPop = closeFmtPop;
			fmtBtn.addEventListener("click", toggleFmtPop);
			advBody.createDiv({ cls: "semlink-mt-config-fieldlabel", text: t("editorEndpoint") });
			const addrInput = advBody.createEl("input", {
				cls: "semlink-editor-input",
				attr: {
					type: "text",
					placeholder: "https://api.openai.com/v1/chat/completions",
					spellcheck: "false",
				},
			});
			addrInput.value = this.opts.adv.endpoint;
			addrInput.addEventListener("change", () => {
				this.opts.onEndpointChange!(addrInput.value);
			});
		}

		const footer = contentEl.createDiv({ cls: "semlink-editor-footer is-simple" });
		const cancelBtn = footer.createEl("button", { cls: "semlink-editor-cancel-btn", text: t("cancel") });
		cancelBtn.addEventListener("click", () => this.close());
		// setIcon 会清空按钮内容（图标吞掉文字的病根）——图标与文字分 span
		const saveBtn = footer.createEl("button", { cls: "semlink-editor-save-btn" });
		const saveIcon = saveBtn.createSpan({ cls: "semlink-mt-key-save-icon" });
		setIcon(saveIcon, "check");
		saveBtn.createSpan({ text: t("mtKeyTestSave") });
		let busy = false;
		const onSave = async (): Promise<void> => {
			const key = keyInput.value.trim();
			if (!key || busy) return;
			// 先测后存（用户拍板"如果提示不过不应该保存"）：失败时状态行
			// 显示原因、弹窗留在原地可改；通过才落盘并关闭
			busy = true;
			saveBtn.disabled = true;
			cancelBtn.disabled = true;
			closeBtn.disabled = true;
			// loading 图标（用户拍板）：测试期间勾换旋转 loader，结束恢复
			setIcon(saveIcon, "loader-2");
			saveIcon.addClass("is-loading");
			status.className = "semlink-mt-config-status";
			status.setText(t("mtKeyTesting"));
			let res: { ok: boolean; message: string };
			try {
				res = await this.opts.onTest(key);
				if (!this.modalEl.isConnected) return;
				if (res.ok) {
					await this.opts.onSubmit(key, res.message);
					this.close();
					return;
				}
			} catch (error) {
				res = { ok: false, message: String(error) };
			}
			setIcon(saveIcon, "check");
			saveIcon.removeClass("is-loading");
			busy = false;
			saveBtn.disabled = false;
			cancelBtn.disabled = false;
			closeBtn.disabled = false;
			status.className = "semlink-mt-config-status is-err";
			status.setText(res.message);
		};
		saveBtn.addEventListener("click", () => void onSave());
		const closeBtn = footer.createEl("button", { cls: "semlink-editor-cancel-btn", text: t("close") });
		closeBtn.addEventListener("click", () => this.close());
		// 空输入：只有 Close（Cherry 同款）；有内容：Cancel + Test & Save
		const syncButtons = (): void => {
			const has = keyInput.value.trim().length > 0;
			cancelBtn.toggleClass("semlink-hidden", !has);
			saveBtn.toggleClass("semlink-hidden", !has);
			closeBtn.toggleClass("semlink-hidden", has);
		};
		keyInput.addEventListener("input", syncButtons);
		syncButtons();
		keyInput.focus();
	}

	onClose() {
		// 自绘 API 类型下拉的文档级监听解绑 + 清场
		this.disposeFmtPop?.();
		this.contentEl.empty();
	}
}

/** 系列供应商选型弹窗（用户拍板"多供应商的点击触发弹窗，确认后进配置，
 *  配置栏 Endpoint 点击再弹此窗切换"）：Qwen/MiniMax/Z.AI 等内置系列的
 *  成员清单——logo + 名称 + 完整 Endpoint，点行即确认。列表不再套文件夹，
 *  本弹窗是成员的唯一入口。 */
/** 系列选成员弹窗——供应商弹窗的唯一实现，对话引导与设置模型页共用
 *  （用户指定：设置页复用对话引导的供应商弹窗）。视觉走引导侧卡片样式域
 *  （semlink-guide-series-modal / semlink-guide-provider-card），能力上保留
 *  设置页所需的选中回显（is-current）与键盘操作（Enter/Space）。端点由
 *  调用方折算好传入（引导侧查目录、设置侧用 rowEndpoint），空则不显示。 */
export class SeriesPickModal extends Modal {
	constructor(
		app: App,
		private opts: {
			title: string;
			/** 当前已选成员名（高亮回显；无已选传空）。 */
			current?: string;
			variants: Array<{ name: string; endpoint: string }>;
			onPick: (name: string) => void;
		},
	) {
		super(app);
		this.modalEl.addClass("semlink-guide-series-modal");
	}

	onOpen() {
		this.titleEl.setText(this.opts.title);
		const grid = this.contentEl.createDiv({ cls: "semlink-guide-provider-grid semlink-guide-provider-grid-vertical" });
		for (const v of this.opts.variants) {
			const card = grid.createDiv({
				cls: `semlink-guide-provider-card${v.name === this.opts.current ? " is-current" : ""}`,
				attr: { role: "button", tabindex: "0" },
			});
			// logo 渲染与引导侧逐行一致（brandLogoOf + 直接挂 svg，未命中
			// 落首字母回退圈）——不走 appendProviderLogo，避免多包一层同名类
			const logoSvg = brandLogoOf(v.name).svg;
			if (logoSvg) {
				const logoEl = card.createDiv({ cls: "semlink-guide-provider-logo" });
				setSvgIcon(logoEl, logoSvg);
			} else {
				card.createDiv({ cls: "semlink-guide-provider-fallback", text: (v.name || "").trim().charAt(0).toUpperCase() || "?" });
			}
			card.createDiv({ cls: "semlink-guide-provider-name", text: v.name === "OpenCode" ? (getLang().startsWith("zh") ? "OpenCode API（按量付费）" : "OpenCode API (pay as you go)")
				: v.name === "OpenCode Go" ? (getLang().startsWith("zh") ? "OpenCode Go（订阅）" : "OpenCode Go (subscription)") : providerLabel(v.name) });
			if (v.endpoint) {
				const preset = CHAT_CATALOG.find(entry => entry.name === v.name);
				const address = preset && catalogEndpoint(preset) === v.endpoint
					? serviceAddress(v.endpoint) : v.endpoint;
				card.createSpan({
					cls: "semlink-guide-provider-endpoint",
					text: address,
					attr: { title: address },
				});
			}
			const activate = (): void => {
				this.opts.onPick(v.name);
				this.close();
			};
			card.addEventListener("click", activate);
			card.addEventListener("keydown", (e) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					activate();
				}
			});
		}
	}

	onClose() {
		this.contentEl.empty();
	}
}

/** 显示名变体 → 表内键：规范化后仍对不上的别名（"Qwen CN" 规范化成
 *  qweencn，而图标键是 qwen）。 */
const LOGO_ALIASES: Record<string, string> = {
	qwencn: "qwen",
	perplexityembeddings: "perplexity", iflytek: "spark", iflytekanthropic: "spark", iflytekspark: "spark",
	fireworksai: "fireworks", togetherai: "together",
};

/** Look up an inline SVG logo for a provider by display name. */
export function providerLogo(name: string): string | undefined {
	const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
	const logo = LOGO_ALIASES[key] ?? key;
	return collectedIcons[logo] ?? PROVIDER_LOGOS[logo];
}

/** Append the provider's brand logo to `target`, or a fallback circle with
 *  the name's initial when no brand logo is known (e.g. custom providers). */
export interface BrandLogo {
	svg?: string;
}

/** Single source of truth for brand iconography: the SVG for a provider or
 *  model-brand name — the official `-color.svg` variant when the lobe-icons
 *  package ships one, the plain mono mark otherwise. Every render site
 *  (settings rows, catalog grid, onboarding cards, model-brand mapping) must
 *  go through this so the same name always yields the same image. */
export function brandLogoOf(name: string): BrandLogo {
	const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
	return { svg: providerLogo(key) };
}

/** 模型 id → 品牌 key（供 brandLogoOf 取模型自己的图标，而非供应商图标）：
 *  优先命名空间前缀（BAAI/、Qwen/、openai/…），再按模型名关键词
 *  （mistral / voyage / embo…）。未命中返回 undefined，调用方退回首字母。 */
export function modelBrandOf(modelId: string): string | undefined {
	const id = modelId.toLowerCase();
	const slash = id.indexOf("/");
	const ns = slash > 0 ? id.slice(0, slash) : undefined;
	const name = slash > 0 ? id.slice(slash + 1) : id;
	if (ns === "baai" || name.includes("bge")) return "baai";
	if (ns === "qwen" || name.includes("qwen") || /^text-embedding-v\d/.test(name)) return "qwen";
	if (ns === "openai" || name.startsWith("text-embedding-3")) return "openai";
	if (ns === "google" || name.includes("gemini")) return "google";
	if (name.includes("voyage")) return "voyageai";
	if (name.includes("mistral")) return "mistral";
	if (name.includes("embo")) return "minimax";
	if (name.includes("cohere")) return "cohere";
	if (name.includes("jina")) return "jina";
	if (name.includes("pplx") || name.includes("perplexity")) return "perplexity";
	if (name.includes("nomic")) return "nomic";
	if (name.includes("mxbai") || name.includes("mixedbread")) return "mixedbread";
	// E5 系列出自微软研究院（intfloat 是模型作者在 HF 上的用户名）
	if (ns === "intfloat" || name.includes("e5-") || name.endsWith("e5")) return "microsoft";
	return ns;
}

/** Safely mount a brand-logo SVG string into an element (checker-safe,
 *  no innerHTML assignment). */
/** Parsed SVG roots by source string: the right pane renders the same
 *  provider logo on every model row (a catalog can carry 2000+ rows), and
 *  re-running DOMParser per row made provider switching lag. Parse once,
 *  clone per mount — the cached root must stay pristine. */
const svgRootCache = new Map<string, Element | null>();

function cachedSvgRoot(svg: string): Element | null {
	let root = svgRootCache.get(svg);
	if (root === undefined) {
		const parsed = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
		root = parsed && parsed.tagName !== "parsererror" ? parsed : null;
		svgRootCache.set(svg, root);
	}
	return root;
}

/** SVG 内部 id 的唯一化计数器（每次挂载递增）。 */
let svgUid = 0;

export function setSvgIcon(el: HTMLElement, svg: string): void {
	el.empty();
	const root = cachedSvgRoot(svg);
	if (!root) return;
	const node = root.cloneNode(true) as Element;
	// SVG 内部 id 唯一化：带 defs 渐变/滤镜的 logo（qwen/gemini 等）把
	// id 写死在源码里，同一 logo 在页面挂多份时 id 重复，路径的
	// url(#id) 全部解析到文档里第一份——若那份恰好躲在 display:none
	// 容器里（如钻入态隐藏的供应商列表），渐变不渲染，所有引用它的
	// 路径集体隐形（Qwen 详情页模型行 logo 空白的根因）。克隆后给每个
	// id 加唯一后缀，并同步改写 url(#…) / href="#…" 引用。
	if (node.querySelector("[id]")) {
		const suffix = `-i${++svgUid}`;
		const rewrite = (e: Element): void => {
			const id = e.getAttribute("id");
			if (id) e.setAttribute("id", id + suffix);
			for (const attr of Array.from(e.attributes)) {
				if (attr.value.includes("url(#")) {
					attr.value = attr.value.replace(/url\(#([^)]+)\)/g, (_m, ref: string) => `url(#${ref}${suffix})`);
				}
				if ((attr.name === "href" || attr.name === "xlink:href") && attr.value.startsWith("#")) {
					attr.value = attr.value + suffix;
				}
			}
			for (const child of Array.from(e.children)) rewrite(child);
		};
		rewrite(node);
	}
	el.appendChild(node);
}

function appendProviderLogo(target: HTMLElement, name: string, logoCls: string): void {
	const logo = brandLogoOf(name).svg;
	if (logo) {
		const logoEl = target.createDiv({ cls: logoCls });
		setSvgIcon(logoEl, logo);
		return;
	}
	const initial = (name || "").trim().charAt(0).toUpperCase() || "?";
	target.createDiv({ cls: "semlink-provider-fallback", text: initial });
}

/** Modal hosting the full provider detail (name / base URL / protocol / key /
 *  model list). Reuses the same editor as the old inline expansion. */
/** 手动添加模型的小弹窗：模型 ID + 上下文长度，保存后追加到供应商清单并自动启用。
 *  设置页模型右栏与引导第三步共用。字段即输即校（ID 必填 + 查重；上下文窗口
 *  支持 32000 / 32K / 1M，留空视为未知），有错时保存钮禁用。 */
export class AddModelModal extends Modal {
	constructor(
		app: App,
		private opts: {
			title: string;
			initial?: { id: string; contextWindow: number };
			/** 查重清单：调用方传当前清单已有的模型 ID（编辑场景排除自身）。 */
			existingIds?: string[];
			onSubmit: (id: string, contextWindow: number) => void;
			onDelete?: () => void;
		},
	) {
		super(app);
		this.modalEl.addClass("semlink-provider-editor-modal");
		this.modalEl.addClass("smart-vault-settings");
	}

	onOpen() {
		this.titleEl.setText(this.opts.title);
		const existing = this.opts.existingIds ?? [];
		const { contentEl } = this;
		contentEl.createDiv({ cls: "semlink-editor-field-label", text: t("chatModelId") });
		const idInput = contentEl.createEl("input", {
			cls: "semlink-editor-input",
			attr: { type: "text", placeholder: "e.g. my-model-v1", spellcheck: "false" },
		});
		idInput.value = this.opts.initial?.id ?? "";
		const idError = contentEl.createDiv({ cls: "semlink-field-error semlink-hidden" });
		contentEl.createDiv({ cls: "semlink-editor-field-label", text: t("chatContextWindow") });
		const ctxInput = contentEl.createEl("input", {
			cls: "semlink-editor-input",
			attr: { type: "text", inputmode: "numeric", placeholder: "e.g. 128000" },
		});
		ctxInput.value = this.opts.initial?.contextWindow ? String(this.opts.initial.contextWindow) : "";
		const ctxError = contentEl.createDiv({ cls: "semlink-field-error semlink-hidden" });

		/** 即输即校：刷新两条错误行并联动保存钮；返回当前是否可提交。
		 *  showErrors=false 时只联动按钮不渲染红字——刚开窗未动笔就见
		 *  "Model ID is required" 是把审错前置了（用户反馈），错误行留给
		 *  首次输入/点确认的时机。 */
		const validate = (showErrors: boolean): boolean => {
			const id = idInput.value.trim();
			const idErr = !id
				? t("mtModelIdRequired")
				: existing.includes(id)
					? t("mtModelIdDuplicate")
					: "";
			if (showErrors) {
				idError.setText(idErr);
				idError.toggleClass("semlink-hidden", !idErr);
			}
			const raw = ctxInput.value.trim();
			// 留空 = 上下文未知（0，列表徽标随之隐藏）；填了就必须能解析
			const parsed = raw ? parseContextWindow(raw) : 0;
			const ctxErr = raw && parsed === null ? t("mtCtxInvalid") : "";
			if (showErrors) {
				ctxError.setText(ctxErr);
				ctxError.toggleClass("semlink-hidden", !ctxErr);
			}
			saveBtn.disabled = !!(idErr || ctxErr);
			return !idErr && !ctxErr;
		};

		const footer = contentEl.createDiv({ cls: "semlink-editor-footer is-simple" });
		if (this.opts.onDelete) {
			footer.createEl("button", { cls: "semlink-editor-delete-link", text: t("chatDeleteModel") })
				.addEventListener("click", () => {
					this.close();
					this.opts.onDelete?.();
				});
		}
		footer.createEl("button", { cls: "semlink-editor-cancel-btn", text: t("cancel") })
			.addEventListener("click", () => this.close());
		const saveBtn = footer.createEl("button", { cls: "semlink-editor-save-btn", text: t("confirm") });
		saveBtn.addEventListener("click", () => {
			if (!validate(true)) return;
			this.opts.onSubmit(idInput.value.trim(), parseContextWindow(ctxInput.value.trim()) ?? 0);
			this.close();
		});
		// 输入即视为动笔：此后错误实时现身（即输即校语义不变）。
		idInput.addEventListener("input", () => validate(true));
		ctxInput.addEventListener("input", () => validate(true));
		validate(false);
		idInput.focus();
	}

	onClose() {
		this.contentEl.empty();
	}
}

// ──── Create cards (add provider / add custom provider) ────

interface ChatProviderDraft {
	name: string;
	icon: string;
	baseUrl: string;
	apiKey: string;
	apiFormat: ChatApiFormat;
}

interface DraftEditorOptions {
	submitLabel: string;
	submitBusyLabel: string;
	/** 表单服务哪条链路：embed 时 Endpoint 占位符提示 Base URL
	 *  （嵌入客户端在 base 后拼 /v1/embeddings），chat 保持原样。 */
	usage?: "chat" | "embed";
	onCancel: () => void;
	onCreated: (provider: ModelProvider) => void;
}

/** Field set of the "add a custom provider" card. Models are not edited
 *  here — after creation they are added from the Models tab ("＋ Add").
 *  Returns a dispose fn (releases the icon dropdown's outside-click
 *  listener) that the hosting modal must call in onClose. */
function renderDraftEditor(
	slot: HTMLElement,
	plugin: SmartVaultPlugin,
	draft: ChatProviderDraft,
	opts: DraftEditorOptions,
): () => void {
	const errorEl = slot.createDiv({ cls: "semlink-draft-error" });
	errorEl.addClass("semlink-hidden");
	let busy = false;

	// ── 图标：左侧正方形图标块，点击展开内置图标面板（缺省 ollama） ──
	// 去重键 = viewBox + 全部路径 d 的集合：整串比对会漏掉写法不同但图形
	// 相同的条目（如 opencode 与 opencodego 的属性大小写/自闭合差异）
	const iconDedupeKey = (svg: string): string =>
		`${svg.match(/viewBox="([^"]*)"/)?.[1] ?? ""}|${
			[...svg.matchAll(/\bd="([^"]*)"/g)].map((x) => x[1]).sort().join("|")
		}`;
	const iconWrap = slot.createDiv({ cls: "semlink-icon-select-wrap" });
	const iconBox = iconWrap.createEl("button", { cls: "semlink-icon-box", attr: { type: "button" } });
	const faceEl = iconBox.createSpan({ cls: "semlink-icon-select-face" });
	const infoEl = iconWrap.createDiv({ cls: "semlink-icon-field-info" });
	infoEl.createSpan({ cls: "semlink-icon-field-name", text: t("mtIcon") });
	const keyEl = infoEl.createSpan({ cls: "semlink-icon-field-key" });
	const panelEl = iconWrap.createDiv({ cls: "semlink-icon-dropdown semlink-hidden" });
	const iconGrid = panelEl.createDiv({ cls: "semlink-icon-picker" });
	const seenSvgs = new Set<string>();
	const swatches = new Map<string, HTMLElement>();
	// 排序按海外用户知名度：缺省的 ollama 置顶 → 美系主流（OpenAI、
	// Anthropic、Google、Meta、Microsoft、xAI）→ 专业嵌入/推理厂商
	//（Cohere、Voyage、Mistral、Groq、OpenRouter、Hugging Face、Jina、
	// Perplexity、NVIDIA、Fireworks、Together、Cerebras）→ 开源权重品牌
	//（BAAI/bge、Nomic、Mixedbread、DeepSeek）→ 国产厂商（Qwen、Moonshot、
	// Z.AI、MiniMax、SiliconFlow、Xiaomi）→ 其余品牌按名称殿后
	const iconPopularity: Record<string, number> = {
		ollama: 0,
		openai: 1,
		anthropic: 2,
		google: 3,
		meta: 4,
		microsoft: 5,
		spacexai: 6,
		cohere: 7,
		voyageai: 8,
		mistral: 9,
		groq: 10,
		openrouter: 11,
		huggingface: 12,
		jina: 13,
		perplexity: 14,
		nvidia: 15,
		fireworks: 16,
		together: 17,
		cerebras: 18,
		baai: 19,
		nomic: 20,
		mixedbread: 21,
		deepseek: 22,
		qwen: 23,
		moonshot: 24,
		zai: 25,
		zaicn: 26,
		minimax: 27,
		siliconflow: 28,
		xiaomi: 29,
		kimiforcoding: 30,
	};
	const logoRank = (key: string): number =>
		iconPopularity[key] ?? Number.MAX_SAFE_INTEGER;
	const orderedKeys = Object.keys(PROVIDER_LOGOS).sort(
		(a, b) => logoRank(a) - logoRank(b) || a.localeCompare(b),
	);
	for (const key of orderedKeys) {
		const svg = PROVIDER_LOGOS[key];
		const dedupeKey = iconDedupeKey(svg);
		if (seenSvgs.has(dedupeKey)) continue;
		seenSvgs.add(dedupeKey);
		const swatch = iconGrid.createDiv({ cls: "semlink-icon-swatch", attr: { "aria-label": key } });
		setSvgIcon(swatch, svg);
		swatches.set(key, swatch);
		swatch.addEventListener("click", () => {
			draft.icon = key;
			refreshFace();
			setPanelOpen(false);
		});
	}
	const refreshFace = (): void => {
		faceEl.empty();
		setSvgIcon(faceEl, PROVIDER_LOGOS[draft.icon] ?? PROVIDER_LOGOS.ollama);
		keyEl.setText(draft.icon || "ollama");
		for (const [key, swatch] of swatches) swatch.toggleClass("is-picked", key === draft.icon);
	};
	// 点击面板外收起（捕获阶段）；弹窗关闭时由 dispose 解绑
	const onDocPoint = (evt: PointerEvent): void => {
		if (!iconWrap.contains(evt.target as Node)) setPanelOpen(false);
	};
	const setPanelOpen = (open: boolean): void => {
		const wasOpen = !panelEl.hasClass("semlink-hidden");
		if (open === wasOpen) return;
		panelEl.toggleClass("semlink-hidden", !open);
		if (open) document.addEventListener("pointerdown", onDocPoint, true);
		else document.removeEventListener("pointerdown", onDocPoint, true);
	};
	refreshFace();
	iconBox.addEventListener("click", () => setPanelOpen(panelEl.hasClass("semlink-hidden")));

	// ── 名称 ──
	slot.createDiv({ cls: "semlink-editor-field-label", text: t("chatProviderName") });
	const nameInput = slot.createEl("input", {
		cls: "semlink-editor-input",
		attr: { type: "text", placeholder: "My Gateway", spellcheck: "false" },
	});
	nameInput.value = draft.name;
	nameInput.addEventListener("input", () => {
		draft.name = nameInput.value;
	});

	// ── API Type*：协议下拉 ──
	slot.createDiv({ cls: "semlink-editor-field-label", text: t("chatApiFormat") });
	const typeSel = slot.createEl("select", { cls: "semlink-editor-select" });
	typeSel.createEl("option", { value: "openai", text: t("mtApiTypeOpenAI") });
	typeSel.createEl("option", { value: "anthropic", text: t("mtApiTypeAnthropic") });
	typeSel.value = draft.apiFormat;
	typeSel.addEventListener("change", () => {
		draft.apiFormat = typeSel.value as ChatApiFormat;
	});

	// ── Endpoint URL*：整行输入（标签用 Endpoint，与供应商文档口径一致） ──
	slot.createDiv({ cls: "semlink-editor-field-label", text: t("editorEndpoint") });
	const endpointInput = slot.createEl("input", {
		cls: "semlink-editor-input",
		attr: {
			type: "text",
			// embed：填 Base URL 即可，嵌入客户端在后面拼 /v1/embeddings
			placeholder: opts.usage === "embed"
				? "e.g., http://localhost:8080"
				: "e.g., http://localhost:8080/v1/completions",
			spellcheck: "false",
		},
	});
	endpointInput.value = draft.baseUrl;
	endpointInput.addEventListener("input", () => {
		draft.baseUrl = endpointInput.value;
	});

	// ── 嵌入流：模型名称（Create 后作为该供应商的嵌入模型启用） ──
	let embedModelName = "";
	if (opts.usage === "embed") {
		slot.createDiv({ cls: "semlink-editor-field-label", text: t("embeddingModel") });
		const modelInput = slot.createEl("input", {
			cls: "semlink-editor-input",
			attr: { type: "text", placeholder: "e.g., nomic-embed-text", spellcheck: "false" },
		});
		modelInput.addEventListener("input", () => {
			embedModelName = modelInput.value.trim();
		});
	}

	// ── Authentication Type：鉴权下拉（无鉴权时隐藏 Key 输入） ──
	slot.createDiv({ cls: "semlink-editor-field-label", text: t("chatApiKey") });
	const authSel = slot.createEl("select", { cls: "semlink-editor-select" });
	authSel.createEl("option", { value: "header", text: t("mtAuthHeader") });
	authSel.createEl("option", { value: "none", text: t("mtAuthNone") });
	const keyLabel = slot.createDiv({ cls: "semlink-editor-field-label", text: t("apiKey") });
	const keyInput = slot.createEl("input", {
		cls: "semlink-editor-input",
		attr: { type: "password", placeholder: "sk-...", spellcheck: "false" },
	});
	keyInput.value = draft.apiKey;
	keyInput.addEventListener("input", () => {
		draft.apiKey = keyInput.value;
	});
	const syncAuth = (): void => {
		const noAuth = authSel.value === "none";
		keyLabel.toggleClass("semlink-hidden", noAuth);
		keyInput.toggleClass("semlink-hidden", noAuth);
		if (noAuth) draft.apiKey = "";
	};
	authSel.addEventListener("change", () => {
		syncAuth();
	});
	syncAuth();

	new Setting(slot)
		.addButton((btn) => btn.setButtonText(t("cancel")).onClick(() => opts.onCancel()))
		.addButton((btn) => {
			btn.setButtonText(opts.submitLabel).setClass("mod-cta").onClick(async () => {
				if (busy) return;
				errorEl.addClass("semlink-hidden");
				if (!draft.baseUrl.trim()) {
					errorEl.setText(t("customNeedsBaseUrl"));
					errorEl.removeClass("semlink-hidden");
					return;
				}
				busy = true;
				btn.setButtonText(opts.submitBusyLabel).setDisabled(true);
				const provider: ModelProvider = {
					id: `provider-${Date.now()}`,
					// 缺省关（用户拍板）：新添加的供应商默认停用
					disabled: true,
					name: draft.name.trim() || draft.baseUrl.trim(),
					...(draft.icon ? { icon: draft.icon } : {}),
					apiBase: draft.baseUrl.trim(),
					apiKey: draft.apiKey,
					apiFormat: draft.apiFormat,
					// 无鉴权的本地端点（如 Ollama）：不该被"配置 API"提示盯上
					...(authSel.value === "none" ? { noAuth: true } : {}),
					// Starts empty; models are added from the Models tab ("＋ Add").
					// 嵌入流：表单里的模型名称直接作为嵌入模型启用。
					...(embedModelName
						? {
							models: [{
								id: embedModelName,
								contextWindow: [...EMBEDDING_CATALOG, ...CHAT_CATALOG]
									.flatMap((e) => e.models)
									.find((m) => m.id === embedModelName)?.contextWindow ?? 8192,
								kind: "embedding" as const,
								enabled: true,
							}],
						}
						: { models: [] as ChatModel[] }),
					curated: true,
				};
				plugin.settings.providers.push(provider);
				await plugin.saveSettings();
				opts.onCreated(provider);
			});
		});

	return () => setPanelOpen(false);
}

/** Catalog entries pinned to the front of the picker grid with a star, in
 *  display order (first = leftmost). */
const FEATURED_PROVIDERS = ["SiliconFlow"];

/** Step 1 of "Add provider": a 3-column grid of catalog cards (logo + name).
 *  Clicking a card creates the provider pre-filled from that catalog entry
 *  (apiKey empty, models from the catalog) and hands it to onCreated, which
 *  closes this modal and opens the provider editor (step 2). */
function renderProviderCatalogGrid(
	containerEl: HTMLElement,
	plugin: SmartVaultPlugin,
	opts: { onCancel: () => void; onCreated: (provider: ModelProvider) => void },
): void {
	const grid = containerEl.createDiv({ cls: "semlink-add-provider-grid" });
	const ordered = [...CHAT_CATALOG].sort(compareProviders);
	for (const entry of ordered) {
		const card = grid.createDiv({ cls: "semlink-add-provider-card" });
		if (FEATURED_PROVIDERS.includes(entry.name)) {
			card.createSpan({ cls: "semlink-add-provider-star", text: "⭐" });
		}
		const logo = brandLogoOf(entry.name).svg;
		if (logo) {
			const logoEl = card.createDiv({ cls: "semlink-add-provider-card-logo" });
			setSvgIcon(logoEl, logo);
		} else {
			card.createDiv({ cls: "semlink-add-provider-card-fallback", text: entry.name.charAt(0).toUpperCase() });
		}
		card.createDiv({ cls: "semlink-add-provider-card-name", text: providerLabel(entry.name) });
		const address = serviceAddress(catalogEndpoint(entry));
		card.createSpan({
			cls: "semlink-add-provider-card-endpoint",
			text: address,
			attr: { title: address },
		});
		card.addEventListener("click", () => void (async () => {
			const provider: ModelProvider = {
				id: `provider-${Date.now()}`,
				name: entry.name,
				apiBase: entry.baseUrl,
				apiKey: "",
				apiFormat: entry.apiFormat,
				// 缺省关（用户拍板）：新实例默认停用，拨开总开关才启用
				disabled: true,
				embedPath: entry.embedPath, wirePath: entry.wirePath,
				models: entry.models.map((m) => ({ ...m })),
			};
			plugin.settings.providers.push(provider);
			await plugin.saveSettings();
			opts.onCreated(provider);
		})());
	}

	// Trailing "custom provider" chip: closes this catalog modal and opens the
	// custom-provider form in its place, reusing the same onCreated callback.
	const customCard = grid.createDiv({ cls: "semlink-add-provider-card semlink-add-provider-card-custom" });
	customCard.createDiv({ cls: "semlink-add-provider-card-fallback", text: "＋" });
	customCard.createDiv({ cls: "semlink-add-provider-card-name", text: t("customProvider") });
	customCard.addEventListener("click", () => {
		opts.onCancel();
		new AddProviderModal(plugin.app, plugin, "custom", opts.onCreated).open();
	});
}

/** "Add a custom provider" card: route id + full details. Rendered inside
 *  the AddProviderModal. Returns renderDraftEditor's dispose fn. */
function renderCustomCard(
	containerEl: HTMLElement,
	plugin: SmartVaultPlugin,
	opts: { onCancel: () => void; onCreated: (provider: ModelProvider) => void; usage?: "chat" | "embed" },
): () => void {
	const card = containerEl.createDiv({ cls: "semlink-add-card" });

	const draft: ChatProviderDraft = {
		name: "",
		// 缺省图标 = ollama；用户可换成库内其它图标
		icon: "ollama",
		baseUrl: "",
		apiKey: "",
		apiFormat: "openai",
	};

	const bodyEl = card.createDiv({ cls: "semlink-add-card-body" });
	return renderDraftEditor(bodyEl, plugin, draft, {
		submitLabel: t("create"),
		submitBusyLabel: t("creating"),
		usage: opts.usage,
		onCancel: opts.onCancel,
		onCreated: opts.onCreated,
	});
}

// ──── Main render ────

/** 引导页的供应商结构（与设置页同源）：系列文件夹聚合（Z.AI / MiniMax /
 *  Xiaomi 系，成员按排名排序、首位即文件夹图标）。排序只看目录顺序——
 *  是否已配置只影响绿点角标，不参与排序。 */
export interface GuideProviderGroup {
	/** 显示名：单供应商名或系列文件夹名（如 "Z.AI"）。 */
	name: string;
	/** 存在即为系列文件夹（成员为目录供应商名，按排名升序）。 */
	members?: string[];
	/** 该项（或文件夹任一成员）已配置 API Key。 */
	configured: boolean;
}

export function buildGuideProviderGroups(plugin: SmartVaultPlugin): GuideProviderGroup[] {
	const configuredOf = (name: string): boolean =>
		plugin.settings.providers.some((x) => x.name === name && !!x.apiKey.trim());
	const rank = providerRank;
	const groups = new Map<string, string[]>();
	const top: string[] = [];
	for (const entry of CHAT_CATALOG) {
		const series = SERIES_FOLDER[entry.name];
		if (series) {
			if (!groups.has(series)) groups.set(series, []);
			groups.get(series)!.push(entry.name);
		} else {
			top.push(entry.name);
		}
	}
	const items: GuideProviderGroup[] = [];
	for (const [name, members] of groups) {
		members.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
		items.push({ name, members, configured: members.some(configuredOf) });
	}
	for (const name of top) {
		items.push({ name, configured: configuredOf(name) });
	}
	const groupRank = (g: GuideProviderGroup): number =>
		g.members ? rank(g.members[0]) : rank(g.name);
	// 排序只看目录顺序：配置状态不参与（绿点角标已足够提示）
	return items.sort((a, b) =>
		groupRank(a) - groupRank(b)
		|| a.name.localeCompare(b.name),
	);
}

/** 嵌入流的供应商分组：与对话目录分开，扁平列出 EMBEDDING_CATALOG
 *  （不做系列合并——嵌入供应商本身就少）。 */
export function buildEmbeddingProviderGroups(plugin: SmartVaultPlugin): GuideProviderGroup[] {
	const configuredOf = (name: string): boolean =>
		plugin.settings.providers.some((x) => x.name === name && !!x.apiKey.trim());
	const items: GuideProviderGroup[] = EMBEDDING_CATALOG.map((entry) => ({
		name: entry.name,
		configured: configuredOf(entry.name),
	}));
	return items.sort(compareProviders);
}

// Existing providers are user-owned. Only missing IDs on matching endpoints are appended.
for (const chat of CHAT_CATALOG) {
	const embed = EMBEDDING_CATALOG.find(e => e.name === chat.name && e.baseUrl === chat.baseUrl);
	if (!embed) continue;
	chat.embedPath = embed.embedPath;
	embed.wirePath = chat.wirePath;
}

/** 把嵌入目录的内置模型并进供应商实例（按 id 缺哪个补哪个，默认启用），
 *  不动对话模型。嵌入引导复用同名已配置实例（如先配过 OpenAI 对话）时
 *  调用——保证嵌入模型永远有得选。 */
export function mergeEmbeddingCatalogModels(provider: ModelProvider): void {
	const entry = EMBEDDING_CATALOG.find((e) => e.name === provider.name);
	if (!entry) return;
	for (const m of entry.models) {
		if (!provider.models.some((x) => x.id === m.id)) {
			provider.models.push({ ...m, kind: "embedding", enabled: true });
		}
	}
}

/** 清洗手动排序 providerOrder：目录里已不存在（被移除/改名）的供应商名、
 *  以及指向旧 logo 分组的大段 SVG 键都会残留在里面——只保留当前目录
 *  条目名、已添加实例名和仍存在的用户文件夹键，其余剔除，避免旧顺序
 *  一直压住默认排名。 */
export function sanitizeProviderOrder(settings: SmartVaultSettings): void {
	const order = settings.providerOrder;
	if (!order || order.length === 0) return;
	const valid = new Set<string>(CHAT_CATALOG.map((e) => e.name));
	for (const p of settings.providers) valid.add(p.name);
	for (const f of settings.providerFolders ?? []) valid.add(`user:${f}`);
	const pruned = order.filter((k) => valid.has(k));
	if (pruned.length !== order.length) settings.providerOrder = pruned;
}

// Semlink website model catalog (model-card.js and catalog.js).
const catalogGlyphs: Record<string, string> = {
	Chat: "M6 4h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 3V6a2 2 0 0 1 2-2z",
	Image: "M4 4h16v16H4zM4 16l5-5 4 4 2-2 5 5M15 9h.01",
	Video: "M3 6h13v12H3zM16 10l5-3v10l-5-3",
	VideoInput: "M6 6h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zM15 10l5-3v10l-5-3",
	Speech: "M4 4h16v12H9l-5 4zM8 9h8m-8 3h5",
	Embeddings: "M4 4h3v3H4zM17 4h3v3h-3zM4 17h3v3H4zM17 17h3v3h-3zM10 10h4v4h-4z",
	Rerank: "M5 20V4m-3 3 3-3 3 3m3 1h10m-10 4h7m-7 4h4",
	Transcription: "M7 4h10v7a5 5 0 0 1-10 0zM4 11a8 8 0 0 0 16 0m-8 8v3",
	Audio: "M3 12h3m3-5v10m3-14v18m3-14v10m3-5h3",
	File: "M7 4h7l5 5v9a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM14 4v5h5M8.5 12h7M8.5 16h5",
};

const capabilityIcons: Record<string, [string, string, string]> = {
	chat: ["Chat", "对话", "Chat"],
	image: ["Image", "图片输入", "Image input"],
	audio: ["Audio", "音频输入", "Audio input"],
	video: ["VideoInput", "视频输入", "Video input"],
	file: ["File", "文件输入", "File input"],
	embedding: ["Embeddings", "嵌入", "Embedding"],
	rerank: ["Rerank", "重排序", "Reranking"],
	tts: ["Speech", "语音合成", "Speech synthesis"],
	asr: ["Transcription", "语音识别", "Speech recognition"],
	generateImage: ["Image", "图片生成", "Image generation"],
	generateVideo: ["Video", "视频生成", "Video generation"],
};

function modelAbilityKeys(provider: string, model: ChatModel): string[] {
	const kind = model.kind ?? "chat";
	const primary = kind === "image" ? "generateImage" : kind === "video" ? "generateVideo" : kind;
	return [...new Set([primary, ...(capabilities[provider + "/" + model.id] ?? [])])]
		.filter(key => Object.prototype.hasOwnProperty.call(capabilityIcons, key));
}

function abilityLabel(key: string): string {
	return capabilityIcons[key][getLang().startsWith("zh") ? 1 : 2];
}

function renderAbility(host: HTMLElement, key: string): void {
	const [icon] = capabilityIcons[key];
	const item = host.createSpan({ cls: "semlink-mt-capability", attr: { role: "img", "aria-label": abilityLabel(key) } });
	const d = catalogGlyphs[icon];
	if (!d) {
		setIcon(item, icon);
		return;
	}
	const svg = item.createSvg("svg", { attr: {
		viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.6",
		"stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true",
	} });
	svg.createSvg("path", { attr: { d } });
}

function renderModelCapabilities(host: HTMLElement, provider: string, model: ChatModel): void {
	for (const key of modelAbilityKeys(provider, model)) renderAbility(host, key);
}

export function renderModelsTab(
	plugin: SmartVaultPlugin,
	containerEl: HTMLElement,
	state: ModelsTabState,
	refresh: () => void,
): void {
	// rAF/滚动绑定宿主文档的窗口：嵌入屏在弹窗里时主窗 rAF 会被遮挡节流。
	const viewWin = containerEl.ownerDocument?.defaultView ?? window;
	const providers = plugin.settings.providers;
	if (syncCatalogModels(providers, CHAT_CATALOG)) void plugin.saveSettings();
	const st = state as {
		selected?: string;
		search?: string;
		modelSel?: string;
		providerSearch?: string;
		providerScroll?: number;
		rowsScroll?: number;
		drilled?: boolean;
		paneObservers?: ResizeObserver[];
	};

	// 展开文件夹后中栏列表「向上跳」取证：点击与恢复各记一条 scrollTop，
	// 挂在面板元素上供 measure 探针（mtTrace）回读。纯内存。
	const mtTrace: string[] = [];
	const pushMtTrace = (tag: string): void => {
		const t = new Date();
		mtTrace.push(`${String(t.getMinutes()).padStart(2, "0")}:${String(t.getSeconds()).padStart(2, "0")}.${String(t.getMilliseconds()).padStart(3, "0")} ${tag}`);
		if (mtTrace.length > 40) mtTrace.splice(0, mtTrace.length - 40);
	};
	(containerEl as HTMLElement & { __mtTrace?: string[] }).__mtTrace = mtTrace;

	/** 目录条目 → settings.providers 实例（按 name 幂等）。 */
	const ensureCatalogProvider = (name: string): ModelProvider | undefined => {
		const existing = providers.find((p) => p.name === name);
		if (existing) return existing;
		const entry = CHAT_CATALOG.find((e) => e.name === name);
		if (!entry) return undefined;
		const provider: ModelProvider = {
			id: `provider-${Date.now()}`,
			name: entry.name,
			apiBase: entry.baseUrl,
			apiKey: "",
			apiFormat: entry.apiFormat,
			embedPath: entry.embedPath, wirePath: entry.wirePath,
			models: entry.models.map((m) => ({ ...m })),
		};
		providers.push(provider);
		return provider;
	};


	// ── 合并视图：全部内置目录条目 + 自定义供应商 ──
	// 排序：手动顺序（拖动滑块后持久化的 providerOrder）优先，
	// 未登记的按目录顺序、再按名称殿后。
	const manualOrder = plugin.settings.providerOrder ?? [];
	const orderIdx = (name: string): number => {
		const i = manualOrder.indexOf(name);
		return i === -1 ? manualOrder.length + 100000 + providerRank(name) : i;
	};
	type Row = {
		key: string;
		name: string;
		live: ModelProvider | null;
		models: ChatModel[];
		/** 归属文件夹键（用户文件夹 / 内置系列 / 相同 logo 组）。 */
		folder: string;
		rank: number;
	};
	const rows: Row[] = [];
	for (const c of CHAT_CATALOG) {
		const live = providers.find((p) => p.name === c.name) ?? null;
		const name = c.name;
		rows.push({
			key: `cat:${name}`,
			name,
			live,
			models: live?.models ?? c.models,
			folder: "",
			rank: orderIdx(name),
		});
	}
	for (const p of providers) {
		if (rows.some((r) => r.live === p)) continue;
		rows.push({
			key: `custom:${p.id}`,
			name: p.name,
			live: p,
			models: p.models,
			folder: "",
			rank: orderIdx(p.name),
		});
	}

	// 分组归属（用户拍板"列表不要文件夹"）：只剩内置系列——系列在列表
	// 里渲染为单行，点击弹选型窗（SeriesPickModal）选成员。用户自建
	// 文件夹与同 logo 组不再参与分组（live.folder 数据保留但忽略）。
	const folderOf = (r: Row): string =>
		SERIES_FOLDER[r.name] ? `series:${SERIES_FOLDER[r.name]}` : "";
	for (const r of rows) r.folder = folderOf(r);

	// 行的完整 Endpoint（选型弹窗展示用）：优先 live 实例（用户改过
	// base/wirePath），未落实回目录条目。与 renderConfig 的 fullEndpoint
	// 同构（base 以 /v1 结尾不重复补）。
	const rowEndpoint = (r: Row): string => {
		if (r.live) {
			const base = (r.live.apiBase ?? "").trim().replace(/\/+$/, "");
			const f = r.live.apiFormat ?? "openai";
			return modelEndpoint(base, r.live.wirePath, f === "anthropic" ? "/v1/messages" : "/v1/chat/completions");
		}
		const entry = CHAT_CATALOG.find((e) => e.name === r.name);
		return entry ? catalogEndpoint(entry) : "";
	};

	rows.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));

	// ── 系列组节点（列表单行渲染 + 选型弹窗的数据源；不再有文件夹）──
	type FolderNode = {
		key: string;
		name: string;
		members: Row[];
		rank: number;
	};
	const nodeMap = new Map<string, FolderNode>();
	const nodeOrder: string[] = [];
	const nodeOf = (key: string): FolderNode => {
		let node = nodeMap.get(key);
		if (!node) {
			node = { key, name: "", members: [], rank: 9999 };
			nodeMap.set(key, node);
			nodeOrder.push(key);
		}
		return node;
	};
	// 按归属填充成员
	for (const r of rows) {
		if (!r.folder) continue;
		nodeOf(r.folder).members.push(r);
	}
	// 凑不满两个成员的系列不成组——成员回到顶层单行
	for (const key of nodeOrder) {
		const node = nodeMap.get(key)!;
		if (node.members.length < 2) {
			for (const m of node.members) m.folder = "";
			node.members = [];
		}
	}
	const nodes = nodeOrder
		.map((k) => nodeMap.get(k)!)
		.filter((n) => n.members.length > 0);
	for (const node of nodes) {
		// 组名：键内名称（"series:Qwen" → "Qwen"）
		node.name = node.key.slice(7);
		// 组排序：手动拖动登记过（providerOrder 里的组键）优先，
		// 否则取成员中最优排名参与混排
		const manualIdx = manualOrder.indexOf(node.key);
		node.rank = manualIdx !== -1
			? manualIdx
			: node.members.length
				? Math.min(...node.members.map((m) => m.rank))
				: 999999;
	}
	nodes.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));

	if (!st.selected || !rows.some((r) => r.key === st.selected)) {
		st.selected = rows[0]?.key ?? "";
	}

	const hasProviderKey = (row: Row): boolean => !!row.live?.apiKey?.trim();
	const updateProviderDot = (row: HTMLElement, enabled: boolean): void => {
		const dot = row.querySelector(".semlink-mt-provider-dot");
		if (!enabled) {
			dot?.remove();
		} else if (!dot) {
			row.createSpan({ cls: "semlink-mt-provider-dot", attr: { role: "img", "aria-label": t("credentialConfigured") } });
		}
	};

	const wrap = containerEl.createDiv({ cls: "semlink-mt" });
	// Cherry 式两栏（容器 >480）：供应商列表与配置表单同屏常驻，点谁配谁，
	// 无钻入无返回（中栏 clamp 172-240 自适应，原生设置弹窗 ~610px 也两栏）。
	// ≤480 放不下两栏：单列 + 钻入（is-drilled），‹ 供应商 返回行回列表。
	// drilled 残留状态在两栏进入时清除。
	const isNarrow = (): boolean => {
		const root = containerEl.closest<HTMLElement>(".semlink-settings-root");
		return (root?.offsetWidth ?? 0) <= 480;
	};
	if (!isNarrow() && st.drilled) st.drilled = false;
	if (st.drilled) wrap.addClass("is-drilled");
	// 键盘可达：role=button 的行支持 Enter/Space 触发（同 settings.ts press）。
	const press = (el: HTMLElement, action: () => void): void => {
		el.addEventListener("keydown", (e) => {
			if (e.key === "Enter" || e.key === " ") {
				e.preventDefault();
				action();
			}
		});
	};

	// 高度自适应：CSS 侧已用 min-height:100% + flex 让面板撑满容器，但个别
	// Obsidian 版本的百分比高度链不完整（容器高度不定），flex 撑不开——
	// 这里用 ResizeObserver 兜底：观察滚动容器与标题行，窗口最大化、字体
	// 就位、标题行高度变化都会触发重算，量出可用高度写成行内 height。
	// 行内 height 只作为 flex-basis 参与：flex 链可用时 grow/shrink 仍把它
	// 修正为正好填满，链路不通时它就是实际高度；min-height:500px 兜底不变。
	const fitPaneHeight = (): void => {
		if (!wrap.isConnected) return;
		// 只管原生设置弹窗宿主（vertical-tab/modal）。内嵌设置屏不在此处
		// 钉高度：屏形态的面板高度由视图 flex 链提供（welcome→layout→detail
		// 全确定），这里再写行内 height 会与 CSS 链打架（量到滚动中间态）。
		const scroller = wrap.closest(
			".vertical-tab-content, .vertical-tab-content-container, .modal-content",
		);
		if (!scroller) return;
		const padBottom = parseFloat(getComputedStyle(scroller).paddingBottom) || 0;
		const bottom = scroller.getBoundingClientRect().bottom - padBottom;
		const top = wrap.getBoundingClientRect().top + scroller.scrollTop;
		const h = Math.round(bottom - top);
		// 高度没变化就不写行内样式：一次冗余写入会再次触发观察回调，
		// 浏览器报 "ResizeObserver loop completed with undelivered notifications"
		if (h > 0 && wrap.style.height !== `${h}px`) wrap.style.height = `${h}px`;
	};
	fitPaneHeight();
	st.paneObservers?.forEach((o) => o.disconnect());
	st.paneObservers = [];
	if (typeof ResizeObserver !== "undefined") {
		// 回调推迟到下一帧执行：回调内写高度会改变被观察元素在同一帧内的
		// 尺寸，同步处理会构成 observer loop —— rAF 打断这个环。
		const ro = new ResizeObserver(() => viewWin.requestAnimationFrame(() => fitPaneHeight()));
		const scroller = wrap.closest(
			".vertical-tab-content, .vertical-tab-content-container, .modal-content",
		);
		const heading = containerEl.querySelector(".setting-item-heading");
		if (scroller) ro.observe(scroller);
		if (heading) ro.observe(heading);
		st.paneObservers.push(ro);
	}

	// ── 中栏：搜索 + 文件夹树/顶层厂商 + 底部添加 ──
	const left = wrap.createDiv({ cls: "semlink-mt-providers" });
	// 中栏顶搜索（Cherry 式）：就地过滤供应商/文件夹名，不整页重建（保焦点）
	const provSearch = left.createDiv({ cls: "semlink-mt-prov-search" });
	const provSearchIcon = provSearch.createDiv({ cls: "semlink-mt-prov-search-icon" });
	setIcon(provSearchIcon, "search");
	const provSearchInput = provSearch.createEl("input", {
		cls: "semlink-mt-prov-search-input",
		attr: { type: "text", placeholder: t("mtSearchProviders"), spellcheck: "false" },
	});
	provSearchInput.value = st.providerSearch ?? "";
	const list = left.createDiv({ cls: "semlink-mt-provider-list" });

	// 选中某行并重建配置栏（普通行点击与选型弹窗确认共用）。组行高亮
	// 由调用方补——成员行不在列表里渲染，data-key 查不到。
	const activateRow = (r: Row): void => {
		st.selected = r.key;
		st.search = "";
		st.modelSel = "";
		// 窄幅单列：选中即钻入其配置页；宽幅两栏只切右栏
		if (isNarrow()) {
			st.drilled = true;
			wrap.addClass("is-drilled");
		}
		// 列表就地切选中态，只重建配置栏（整页重建大目录会卡）
		list.querySelectorAll(".semlink-mt-provider.is-active").forEach((el) => el.removeClass("is-active"));
		renderConfig(false);
	};

	const renderProviderRow = (parent: HTMLElement, r: Row): void => {
		const isSelected = st.selected === r.key;
		const row = parent.createDiv({
			cls: "semlink-mt-provider" + (isSelected ? " is-active" : ""),
			attr: { "data-key": r.key },
		});
		// 行内拖动重排（落到别的供应商行上=插到它前面，落到文件夹上=归档；
		// 目录预览行也可参与排序，归档仍仅限已添加实例）。把手槽位已移除
		// （用户拍板"供应商的图标和文字整体往左移动"）：整行即把手，
		// 图标+文字贴左对齐，重排功能不变。
		row.draggable = true;
		const onDragStart = (e: DragEvent): void => {
			row.addClass("is-dragging");
			e.dataTransfer?.setData("text/semlink-provider", r.name);
			if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
		};
		row.addEventListener("dragstart", onDragStart);
		// 行间重排：拖中的行顶缘出现插入线，松手按当前展示顺序插入目标行之前
		row.addEventListener("dragover", (e) => {
			const types = e.dataTransfer?.types;
			if (!types?.includes("text/semlink-provider") && !types?.includes("text/semlink-folder")) return;
			e.preventDefault();
			e.stopPropagation();
			row.addClass("is-droptarget-row");
		});
		row.addEventListener("dragleave", () => row.removeClass("is-droptarget-row"));
		row.addEventListener("drop", (e) => {
			e.preventDefault();
			e.stopPropagation();
			row.removeClass("is-droptarget-row");
			const dt = e.dataTransfer;
			// 被拖的可以是供应商（名称）或文件夹（键）
			const dragged = dt?.getData("text/semlink-provider") || dt?.getData("text/semlink-folder");
			if (!dragged || dragged === r.name) return;
			const seq = displaySequence();
			const target = seq.indexOf(r.name);
			if (seq.indexOf(dragged) === -1 || target === -1) return;
			seq.splice(seq.indexOf(dragged), 1);
			seq.splice(seq.indexOf(r.name), 0, dragged);
			plugin.settings.providerOrder = seq;
			void plugin.saveSettings().then(() => refreshKeepInner());
		});
		row.addEventListener("dragend", () => {
			row.removeClass("is-dragging");
			list.querySelectorAll(".is-droptarget-row").forEach((el) => el.removeClass("is-droptarget-row"));
		});
		row.addEventListener("click", () => {
			if (st.selected === r.key && (st.drilled || !isNarrow())) {
				// 宽幅：配置已在右栏，重复点击不重建；窄幅已钻入该供应商同理
				return;
			}
			activateRow(r);
			row.addClass("is-active");
		});
		const logo = row.createDiv({ cls: "semlink-mt-provider-logo" });
		appendProviderLogo(logo, r.live?.icon || r.name, "semlink-mt-logo-svg");
		const info = row.createDiv({ cls: "semlink-mt-provider-info" });
		info.createDiv({ cls: "semlink-mt-provider-name", text: providerLabel(r.name) });
		updateProviderDot(row, hasProviderKey(r));
	};

	// 系列组行（用户拍板"不要文件夹"）：整组渲染为单行，点击弹选型窗
	// （SeriesPickModal）选成员。布局与普通供应商行同款：图标取成员中
	// 最热门（排名最优）者，ON 徽标任一成员点亮即显示。
	const renderGroupRow = (node: FolderNode): void => {
		const hottest = [...node.members].sort(
			(a, b) => a.rank - b.rank || a.name.localeCompare(b.name),
		)[0];
		const row = list.createDiv({
			cls:
				"semlink-mt-provider is-group" +
				(node.members.some((m) => m.key === st.selected) ? " is-active" : ""),
			attr: { "data-key": node.key },
		});
		// 整组作为整体参与排序（与普通行同款把手：整行即把手）
		row.draggable = true;
		const onDragStart = (e: DragEvent): void => {
			row.addClass("is-dragging");
			e.dataTransfer?.setData("text/semlink-folder", node.key);
			if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
		};
		row.addEventListener("dragstart", onDragStart);
		// 组行也是重排落点：按展示顺序插到该组前面（复用行间重排语义，
		// 不再"拖入归档"——文件夹已移除）
		row.addEventListener("dragover", (e) => {
			const types = e.dataTransfer?.types;
			if (!types?.includes("text/semlink-provider") && !types?.includes("text/semlink-folder")) return;
			e.preventDefault();
			e.stopPropagation();
			row.addClass("is-droptarget-row");
		});
		row.addEventListener("dragleave", () => row.removeClass("is-droptarget-row"));
		row.addEventListener("drop", (e) => {
			e.preventDefault();
			e.stopPropagation();
			row.removeClass("is-droptarget-row");
			const dragged =
				e.dataTransfer?.getData("text/semlink-provider") ||
				e.dataTransfer?.getData("text/semlink-folder");
			if (!dragged || dragged === node.key) return;
			const seq = displaySequence();
			const target = seq.indexOf(node.key);
			if (seq.indexOf(dragged) === -1 || target === -1) return;
			seq.splice(seq.indexOf(dragged), 1);
			seq.splice(seq.indexOf(node.key), 0, dragged);
			plugin.settings.providerOrder = seq;
			void plugin.saveSettings().then(() => refreshKeepInner());
		});
		row.addEventListener("dragend", () => {
			row.removeClass("is-dragging");
			list.querySelectorAll(".is-droptarget-row").forEach((el) => el.removeClass("is-droptarget-row"));
		});
		if (hottest) {
			const logo = row.createDiv({ cls: "semlink-mt-provider-logo" });
			appendProviderLogo(logo, hottest.name, "semlink-mt-logo-svg");
		}
		const info = row.createDiv({ cls: "semlink-mt-provider-info" });
		info.createDiv({ cls: "semlink-mt-provider-name", text: providerLabel(node.name) });
		updateProviderDot(row, node.members.some(hasProviderKey));
		const openPicker = (): void => {
			// 已配置过接入源的系列（用户拍板）：点行直接进详情，不再弹
			// 选型窗——选中成员存在 live 实例（接入源已落定）即直进；
			// 从未选过成员或尚无实例时才弹选型窗。窄幅已钻入同理不重建。
			const current = node.members.find((m) => m.key === st.selected);
			if (current?.live) {
				if (st.drilled || !isNarrow()) return;
				activateRow(current);
				list.querySelector<HTMLElement>(`[data-key="${node.key}"]`)?.addClass("is-active");
				return;
			}
			new SeriesPickModal(plugin.app, {
				title: providerLabel(node.name),
				current: current?.name ?? "",
				variants: node.members.map((m) => ({ name: m.name, endpoint: rowEndpoint(m) })),
				onPick: (name) => {
					const member = node.members.find((m) => m.name === name);
					if (!member) return;
					if (member.key === st.selected && (st.drilled || !isNarrow())) return;
					activateRow(member);
					// 成员行不在列表渲染——把组行点亮
					list.querySelector<HTMLElement>(`[data-key="${node.key}"]`)?.addClass("is-active");
				},
			}).open();
		};
		row.addEventListener("click", openPicker);
		press(row, openPicker);
	};

	// 系列组与顶层厂商混排：组以成员中排名最优（调用量最大）的供应商
	// 作为排序依据，热门在上；未排名的按名称殿后。
	const items: { rank: number; name: string; node?: FolderNode; row?: Row }[] = [];
	for (const node of nodes) {
		items.push({ rank: node.rank, name: node.name, node });
	}
	for (const r of rows.filter((x) => !x.folder)) {
		items.push({ rank: r.rank, name: r.name, row: r });
	}
	// 列表顺序只由用户拖拽/目录排名决定，不做"已配置置顶"：
	// 选中或配置某个 Provider 后列表顺序稳定，不会跳到最上面。
	items.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));

	// 当前展示顺序：顶层供应商记名称，系列组记其键 + 成员名序列——
	// 拖动重排以此为基准生成新的持久化顺序
	const displaySequence = (): string[] => {
		const seq: string[] = [];
		for (const item of items) {
			if (item.node) {
				seq.push(item.node.key);
				for (const m of item.node.members) seq.push(m.name);
			} else if (item.row) {
				seq.push(item.row.name);
			}
		}
		return seq;
	};
	// 列表渲染（可重入）：供应商搜索就地过滤——组名或任一成员命中=整组
	// 保留（成员在选型弹窗里）；无关键词=全量。重建的是 list 内容，
	// 搜索框不动（焦点保留）。
	const renderProviderList = (): void => {
		list.empty();
		const q = (st.providerSearch ?? "").trim().toLowerCase();
		const matchesProvider = (name: string) =>
			name.toLowerCase().includes(q) || providerLabel(name).toLowerCase().includes(q);
		for (const item of items) {
			if (item.node) {
				const hit =
					!q ||
					matchesProvider(item.node.name) ||
					item.node.members.some((m) => matchesProvider(m.name));
				if (!hit) continue;
				renderGroupRow(item.node);
			} else if (item.row) {
				if (q && !matchesProvider(item.row.name)) continue;
				renderProviderRow(list, item.row);
			}
		}
	};
	renderProviderList();
	provSearchInput.addEventListener("input", () => {
		st.providerSearch = provSearchInput.value;
		renderProviderList();
	});
	// 底部添加（Cherry 式通栏描边钮）
	const addRow = left.createDiv({ cls: "semlink-mt-add-row" });
	addRow.createEl("button", { cls: "semlink-mt-add semlink-btn-ghost", text: t("catalogTitle") })
		.addEventListener("click", () => window.open("https://getsemlink.com/models/", "_blank", "noopener,noreferrer"));
	const addBtn = addRow.createEl("button", {
		cls: "semlink-mt-add semlink-btn-ghost",
		text: "＋ " + t("addProvider"),
	});
	addBtn.addEventListener("click", () => {
		new AddProviderModal(plugin.app, plugin, "custom", () => refreshKeepInner()).open();
	});

	// ── 右栏：所选供应商的内联配置（Cherry 式）──
	// 头部（名称+获取密钥外链+竖点菜单+总开关）→ API 密钥（眼睛+检测）→
	// API 地址（协议+Base+端点预览）→ 模型（计数+行内搜索+添加+开关行）。
	// 点供应商只重建此栏：大目录动辄上千个模型行，整页刷新会明显卡顿；
	// 中栏仅就地切换 is-active。整页 refresh 仍走 refreshKeepInner。
	const configCol = wrap.createDiv({ cls: "semlink-mt-config" });
	let rowsHost: HTMLElement | null = null;

	const refreshKeepInner = (): void => {
		st.providerScroll = list.scrollTop;
		if (rowsHost) st.rowsScroll = rowsHost.scrollTop;
		pushMtTrace(`keepInner capture listScroll=${list.scrollTop}`);
		refresh();
	};

	const fmtCtx = (n?: number): string => {
		if (!n || n <= 0) return "";
		if (n >= 1000000) return `${Math.round((n / 1000000) * 10) / 10}M`;
		if (n >= 1000) return `${Math.round(n / 1000)}K`;
		return String(n);
	};

	// Refresh the provider or series indicator in place after a settings change.
	const syncProviderDot = (row: Row): void => {
		const group = nodeMap.get(row.folder);
		const rowEl = list.querySelector<HTMLElement>(`[data-key="${group?.key ?? row.key}"]`);
		if (!rowEl) return;
		updateProviderDot(rowEl, group ? group.members.some(hasProviderKey) : hasProviderKey(row));
	};

	/** 落实目录条目实例（首次配置 Key/开关/加模型时）；模型清单已带。 */
	const ensureLive = (row: Row): ModelProvider | null => {
		if (!row.live) {
			const created = ensureCatalogProvider(row.name);
			if (!created) return null;
			row.live = created;
			row.models = created.models;
		}
		return row.live;
	};

	const renderConfig = (restoreScroll: boolean): void => {
		const sel = rows.find((r) => r.key === st.selected) ?? null;
		configCol.empty();
		rowsHost = null;
		// 钻入态返回（用户拍板"Google 左边增加返回箭头"+"上面那行空行去掉"）：
		// 箭头内嵌头部名称左侧（‹ Google 同排）。原独立返回行整行都被吸顶
		// 头的不透光防透层（::before 上延 60px 实底）盖住——文字看不见，只剩
		// 一条空行，故整行撤掉。渲染条件只看 drilled，宽窄由 CSS 管（两栏
		// 容器块藏箭头），跨尺寸拖动不产生"无箭头的死态"。
		const goBack = (): void => {
			st.drilled = false;
			wrap.removeClass("is-drilled");
		};
		if (st.drilled && !sel) {
			// 空态兜底：无头部可挂内嵌箭头，退回独立返回行（此态无吸顶头，
			// 防透层不存在，不会重演盖字问题）
			const back = configCol.createDiv({
				cls: "semlink-mt-back is-clickable",
				attr: { role: "button", tabindex: "0" },
			});
			setIcon(back.createSpan({ cls: "semlink-mt-back-icon" }), "chevron-left");
			back.createSpan({ cls: "semlink-mt-back-text", text: t("mtProvidersTitle") });
			back.addEventListener("click", goBack);
			press(back, goBack);
		}
		if (!sel) {
			// 无供应商空态：虚线卡 + 下一步动作（图标 / 一句话 / 一个按钮）
			const empty = configCol.createDiv({ cls: "semlink-mt-empty" });
			const emptyIcon = empty.createDiv({ cls: "semlink-mt-empty-icon" });
			setIcon(emptyIcon, "blocks");
			empty.createDiv({ cls: "semlink-mt-empty-text", text: t("mtEmptyHint") });
			empty.createEl("button", { cls: "semlink-btn-secondary", text: t("addProvider") })
				.addEventListener("click", () => {
					new AddProviderModal(plugin.app, plugin, "custom", () => refreshKeepInner()).open();
				});
			return;
		}

		const keysUrl = CHAT_CATALOG.find((e) => e.name === sel.name)?.keysUrl;
		// 目录兜底（用户拍板"endpoint 必须显示对"）：未添加实例的目录供应商
		// （live=null）不能落到 "openai"+裸路径 的默认值——按目录条目显示
		// 正确的协议与完整 Endpoint（Anthropic = https://api.anthropic.com
		// + /v1/messages，已经官方文档检索核实）。
		const catalogEntry = CHAT_CATALOG.find((e) => e.name === sel.name);
		const curApiFormat = (): ChatApiFormat =>
			(sel.live?.apiFormat ?? catalogEntry?.apiFormat ?? "openai");
		const curApiBase = (): string =>
			(sel.live?.apiBase ?? catalogEntry?.baseUrl ?? "").trim().replace(/\/+$/, "");
		// 完整 Endpoint = base + 协议默认路径（或 wirePath 覆盖）；显示与
		// 请求侧（v1Base + 操作路径）同构：base 已以 /v1 结尾则不重复补
		// （portal.qwen.ai/v1 曾显示成 /v1/v1/… 的病根）
		const chatDefaultPath = (f: ChatApiFormat): string =>
			f === "anthropic" ? "/v1/messages" : "/v1/chat/completions";
		const fullEndpoint = (): string => {
			const base = curApiBase();
			const f = curApiFormat();
			const wire = (sel.live ? sel.live.wirePath : catalogEntry?.wirePath)?.trim();
			return modelEndpoint(base, wire, chatDefaultPath(f));
		};

		// ── 头部：名称 + 总开关。原竖点菜单（清除/删除）移除（用户拍板
		// "不要显示这个更多图标"），功能迁到列表行的 hover 竖点上 ──
		const head = configCol.createDiv({ cls: "semlink-mt-config-head" });
		if (st.drilled) {
			// 钻入态：返回箭头与标题同排（‹ Google），点击回供应商列表
			const back = head.createDiv({
				cls: "semlink-mt-config-back is-clickable",
				attr: { role: "button", tabindex: "0", "aria-label": t("mtProvidersTitle") },
			});
			setIcon(back.createSpan({ cls: "semlink-mt-config-back-icon" }), "chevron-left");
			back.addEventListener("click", goBack);
			press(back, goBack);
		}
		// 标题（用户拍板）：系列成员固定显示系列名（模型名称，如 Qwen），
		// 不随成员切换变成 "Qwen CN"；成员（供应商）名称在接入源行右侧显示
		const seriesGroup = sel.folder ? nodes.find((n) => n.key === sel.folder) : undefined;
		head.createSpan({
			cls: "semlink-mt-config-name",
			text: providerLabel(seriesGroup?.name ?? sel.name),
		});
		// ── Endpoint 节（系列供应商专属，用户拍板"在 API Key 上面增加一个
		// Endpoint，点击出现弹窗选择"）：显示当前成员的完整端点，点击弹
		// 选型窗切换成员（切换 = 选中同组另一行并重建配置栏）。 ──
		if (sel.folder) {
			const groupNode = nodes.find((n) => n.key === sel.folder);
			if (groupNode && groupNode.members.length > 1) {
				const epSection = configCol.createDiv({ cls: "semlink-mt-config-section semlink-mt-config-endpoint" });
				const epRow = epSection.createDiv({
					cls: "semlink-mt-config-eprow is-clickable",
					attr: { role: "button", tabindex: "0" },
				});
				// 单行编排（用户拍板"这个 URL 可以省略"）：标签 + 成员名 +
				// chevron，完整 URL 不再展示（点击行弹选型窗即可见各成员端点）。
				const epHead = epRow.createDiv({ cls: "semlink-mt-config-ephead" });
				epHead.createDiv({ cls: "semlink-mt-config-label", text: t("mtEndpointLabel") });
				// 右侧显示当前接入源成员（供应商）名称（用户拍板）
				epHead.createSpan({ cls: "semlink-mt-config-epmember", text: providerLabel(sel.name) });
				const epChev = epHead.createDiv({ cls: "semlink-mt-config-epchev" });
				setIcon(epChev, "chevron-right");
				const openPicker = (): void => {
					new SeriesPickModal(plugin.app, {
						title: providerLabel(groupNode.name),
						current: sel.name,
						variants: groupNode.members.map((m) => ({ name: m.name, endpoint: rowEndpoint(m) })),
						onPick: (name) => {
							if (name === sel.name) return;
							const member = groupNode.members.find((m) => m.name === name);
							if (!member) return;
							activateRow(member);
							list.querySelector<HTMLElement>(`[data-key="${groupNode.key}"]`)?.addClass("is-active");
						},
					}).open();
				};
				epRow.addEventListener("click", openPicker);
				press(epRow, openPicker);
			}
		}

		// ── API 密钥 节（始终渲染——noAuth 只是不参与请求，隐藏整节会让
		// 用户误以为配置丢失，切鉴权也不再清空 Key）。Cherry 式双态（用户
		// 拍板）：已存 Key 时只读胶囊（掩码 + 尾号）+ 铅笔/竖点；铅笔切回
		// 输入框，竖点菜单测试连接/清除配置；Save 落盘后回到只读态。 ──
		{
			const keySection = configCol.createDiv({ cls: "semlink-mt-config-section semlink-mt-config-keysec" });
			const keyRow = keySection.createDiv({ cls: "semlink-mt-config-keyrow" });
			// 检测状态行：绿=连通（附在线模型数），红=失败（附原因）；不弹
			// Notice。建在行外——行内容按态重建时状态行保持不动。
			keySection.createDiv({ cls: "semlink-mt-config-status" });
			// 只读态掩码：尾号 4 位明文，其余 *（8-24 个，够辨识不泄长度）
			const maskKey = (k: string): string => {
				const tail = k.length > 4 ? k.slice(-4) : "";
				const n = Math.max(8, Math.min(24, k.length - tail.length));
				return `${"*".repeat(n)}${tail}`;
			};
			// 连通性测试：结果返回给调用方（弹窗内反馈；不直接写配置页状态行）
			const testKey = async (
				live: NonNullable<ReturnType<typeof ensureLive>>,
				key: string,
			): Promise<{ ok: boolean; message: string }> => {
				const base = live.apiBase.trim().replace(/\/+$/, "");
				const format = live.apiFormat ?? "openai";
				const chatUrl = fullEndpoint();
				// 在线模型列表：只作 chat 探测候选（公开 /models 不做鉴权，
				// 不能作为通过依据——「Save&Test 通过但真聊 401」第一通道）。
				let fetchedIds: string[] = [];
				try {
					fetchedIds = (await raceTimeout(fetchModelIds(base, key, format)) ?? []).map((m) => m.id);
				} catch { /* /models 缺失或 401——交给探测裁决 */ }
				const chatCurated = live.models.filter((m) => (m.kind ?? "chat") === "chat").map((m) => m.id);
				const embedCurated = live.models.filter((m) => m.kind === "embedding").map((m) => m.id);
				// 纯嵌入供应商（用户报障 2026-11-13：探测打到 SiliconFlow 随机
				// 禁用模型上报「Model disabled.」）→ 走 /embeddings 探测。
				// 不看 fetchedIds——有效 key 能拉到全量列表，但该供应商的用途
				// 是嵌入，chat 探测只会打到随机模型。
				if (chatCurated.length === 0 && embedCurated.length > 0) {
					for (const modelId of embedCurated.slice(0, 3)) {
						const probe = await probeEmbeddingsRoute(modelEndpoint(base, live.embedPath, "/v1/embeddings"), key, modelId);
						if (!probe) return { ok: false, message: `${t("mtDetectFail")} · 0` };
						if (probe.definitive) return probe;
						// 不定（模型不可用等）→ 试下一个嵌入模型
					}
					return { ok: false, message: `${t("mtDetectFail")} · 嵌入模型不可用` };
				}
				// chat 候选：配置的 chat 模型优先（端点+用途都保证），在线列表
				// 补充（禁用/不适用模型由 definitive 标记跳过、换下一个）。
				const isGo = chatUrl === "https://opencode.ai/inference/go/openai/v1/chat/completions";
				// Go 目录含限定客户端的免费模型、决策和嵌入模型。只用当前订阅内的对话 ID。
				const goChats = chatCurated.filter(id => !id.endsWith("-free") && (!fetchedIds.length || fetchedIds.includes(id)));
				const candidates = [...new Set(isGo ? goChats : [...chatCurated, ...fetchedIds])].slice(0, 5);
				if (candidates.length === 0) {
					const probe = await probeChatRouteNoModel(chatUrl, key, format);
					return probe ?? { ok: false, message: `${t("mtDetectFail")} · 0` };
				}
				let last = "";
				for (const modelId of candidates) {
					const probe = await probeChatRoute(chatUrl, key, format, modelId);
					if (!probe) return { ok: false, message: `${t("mtDetectFail")} · 0` };
					if (probe.ok) {
						return {
							ok: true,
							message: fetchedIds.length > 0
								? t("mtDetectOk").replace("{n}", String(fetchedIds.length))
								: probe.message,
						};
					}
					last = probe.message;
					if (probe.definitive) return probe; // 401/403 = key 问题，无需换候选
					// 不定（该候选禁用/不存在）→ 换下一个候选
				}
				return { ok: false, message: last || `${t("mtDetectFail")} · 0` };
			};
			// 配置弹窗（用户拍板参考 Cherry Configuration 流程）：空态 ghost
			// 钮与已配置态铅笔都进本弹窗；Test & Save = 落盘 + 检测反馈
			// Endpoint 编辑提交：拆解落盘（base/wirePath，curated）
			const onEndpointChange = (raw: string): void => {
				const live = ensureLive(sel);
				if (!live) return;
				const trimmed = raw.trim().replace(/\/+$/, "");
				const d = chatDefaultPath(live.apiFormat ?? "openai");
				if (!trimmed) {
					live.apiBase = "";
					delete live.wirePath;
				} else if (trimmed.endsWith(d)) {
					live.apiBase = trimmed.slice(0, trimmed.length - d.length).replace(/\/+$/, "");
					delete live.wirePath;
				} else if (trimmed.endsWith("/v1")) {
					live.apiBase = trimmed;
					delete live.wirePath;
				} else {
					try {
						const u = new URL(trimmed);
						live.apiBase = u.origin;
						const p = u.pathname.replace(/\/+$/, "");
						live.wirePath = p && p !== "/" ? p : "/";
					} catch {
						return;
					}
				}
				live.curated = true;
				void plugin.saveSettings();
			};
			const openKeyModal = (): void => {
				new KeyModal(plugin.app, {
					title: t("mtKeyModalTitle").replace("{name}", sel.name),
					keysUrl,
					initial: sel.live?.apiKey ?? "",
					adv: {
						apiFormat: curApiFormat(),
						endpoint: fullEndpoint(),
					},
					onTest: (key) => {
						const live = ensureLive(sel);
						return live ? testKey(live, key) : Promise.resolve({ ok: false, message: t("mtDetectFail") });
					},
					onFormatChange: (fmt) => {
						const live = ensureLive(sel);
						if (!live) return fullEndpoint();
						live.apiFormat = fmt;
						live.curated = true;
						void plugin.saveSettings();
						return fullEndpoint();
					},
					onEndpointChange,
					onSubmit: (key) => {
						const live = ensureLive(sel);
						if (!live) return;
						live.apiKey = key;
						live.curated = true;
						void plugin.saveSettings();
						syncProviderDot(sel);
						renderKeyRow();
						// 成功提示只在弹窗内反馈（用户拍板"不要显示这个"）——
						// 配置页状态行保持空（:empty 隐藏）
					},
				}).open();
			};
			// 行内容按态重建。标签恒在；取钥外链只在未配置时显示（用户拍板
			// "配置完成不显示 get key"——有 Key 就不需要再取钥）。
			const renderKeyRow = (): void => {
				keyRow.empty();
				const savedKey = sel.live?.apiKey ?? "";
				const keyLabel = keyRow.createDiv({ cls: "semlink-mt-config-label semlink-mt-config-keylabel" });
				keyLabel.createSpan({ text: t("apiKey") });
				if (keysUrl && !savedKey) {
					// Get Key 图标（用户拍板"这个改成图标"）：外链图标钮，
					// 点击打开供应商的取钥网址
					const linkBtn = keyLabel.createDiv({
						cls: "semlink-mt-config-link is-clickable",
						attr: { "aria-label": t("editorGetKey") },
					});
					setIcon(linkBtn, "external-link");
					linkBtn.addEventListener("click", () => window.open(keysUrl));
				}
				if (savedKey) {
					// 只读态：掩码胶囊（尾号单独 span，星号段可截断不伤尾号）。
					// 铅笔 + 删除内嵌在胶囊右缘（用户拍板"编辑和更多按钮嵌入
					// 到密码框里面去"；"更多只保留删除，用删除图标"）
					const pill = keyRow.createDiv({ cls: "semlink-mt-config-keypill" });
					const tail = savedKey.length > 4 ? savedKey.slice(-4) : "";
					pill.createSpan({ cls: "semlink-mt-config-keypill-mask", text: maskKey(savedKey).slice(0, -tail.length) });
					if (tail) pill.createSpan({ cls: "semlink-mt-config-keypill-tail", text: tail });
					const pillActions = pill.createDiv({ cls: "semlink-mt-config-keypill-actions" });
					const editBtn = pillActions.createDiv({
						cls: "semlink-mt-config-icon-btn is-clickable",
						attr: { "aria-label": t("mtKeyEdit") },
					});
					setIcon(editBtn, "pencil");
					editBtn.addEventListener("click", () => openKeyModal());
					// 删除钮：点击直接弹删除确认（DeleteProviderModal 内含
					// 二次确认防误触）
					const delBtn = pillActions.createDiv({
						cls: "semlink-mt-config-icon-btn is-clickable",
						attr: { "aria-label": t("deleteProvider") },
					});
					setIcon(delBtn, "trash-2");
					delBtn.addEventListener("click", () => {
						const activePid = (plugin.settings.embeddingModelKey || "").split("::")[0];
						const pid = sel.live?.id;
						if (!pid) return;
						new DeleteProviderModal(plugin.app, sel.name, () => {
							plugin.settings.providers = plugin.settings.providers.filter((x) => x.id !== pid);
							if (activePid === pid) {
								plugin.settings.embeddingModelKey = "";
							}
							void plugin.saveSettings().then(() => refreshKeepInner());
						}).open();
					});
					return;
				}
				// 空态 ghost（用户拍板参考 Cherry BurnCloud）：输入框同规格的
				// 整行钮，居中 key 图标 + 「添加 API 密钥」，点击进配置弹窗
				const ghost = keyRow.createDiv({
					cls: "semlink-mt-config-keyghost is-clickable",
					attr: { "aria-label": t("mtKeyGhost") },
				});
				setIcon(ghost.createDiv({ cls: "semlink-mt-config-keyghost-icon" }), "key");
				ghost.createSpan({ cls: "semlink-mt-config-keyghost-text", text: t("mtKeyGhost") });
				ghost.addEventListener("click", () => openKeyModal());
			};
			renderKeyRow();
		}

		// ── 模型 节：计数徽标 + 行内搜索 + ＋添加；下方开关行列表 ──
		const modelSection = configCol.createDiv({ cls: "semlink-mt-config-section semlink-mt-config-models" });
		const modelLabelRow = modelSection.createDiv({ cls: "semlink-mt-config-labelrow" });
		modelLabelRow.createDiv({ cls: "semlink-mt-config-label", text: t("mtModelsTitle") });
		const chip = modelLabelRow.createSpan({ cls: "semlink-mt-config-chip", text: String(sel.models.length) });
		const searchRow = modelLabelRow.createDiv({ cls: "semlink-mt-search is-compact" });
		const searchIcon = searchRow.createDiv({ cls: "semlink-mt-search-icon" });
		setIcon(searchIcon, "search");
		const searchInput = searchRow.createEl("input", {
			cls: "semlink-mt-search-input",
			attr: { type: "text", placeholder: t("guideSearchModel"), spellcheck: "false" },
		});
		searchInput.value = st.search ?? "";
		// 圆形清除钮：有词时出现，一键清词并回焦（不发 Notice，走行内反馈）
		const searchClear = searchRow.createEl("button", {
			cls: "semlink-mt-search-clear",
			attr: { "aria-label": t("mtSearchClear") },
		});
		setIcon(searchClear, "x");
		const syncSearchUI = (): void => {
			searchRow.toggleClass("has-value", !!searchInput.value);
		};
		// 添加模型钮（用户拍板"参考 Cherry 的 +"）：方形描边图标钮，
		// 只有 + 号，无障碍名称由 aria-label 提供。
		const addModelBtn = modelLabelRow.createEl("button", {
			cls: "semlink-mt-add-model",
			attr: { "aria-label": t("mtAddModel") },
		});
		setIcon(addModelBtn, "plus");
		addModelBtn.addEventListener("click", () => {
			new AddModelModal(plugin.app, {
				title: t("mtAddModel"),
				existingIds: sel.models.map((x) => x.id),
				onSubmit: (id, contextWindow) => {
					if (!ensureLive(sel)) return;
					sel.models.push({ id, contextWindow, enabled: true });
					void plugin.saveSettings();
					renderRows();
					updateCount();
				},
			}).open();
		});
		const filters = modelSection.createDiv({ cls: "semlink-ability-filters", attr: {
			role: "group", "aria-label": getLang().startsWith("zh") ? "模型能力" : "Model capabilities",
		} });
		let selectedAbility = "";
		// 模型行列表：卡即滚动容器，行贴卡边，行间 hairline 由 .semlink-card 生成
		const rh = modelSection.createDiv({ cls: "semlink-mt-rows semlink-card semlink-mt-rows-card" });
		rowsHost = rh;
		// 窗口化渲染的滚动监听卸载钩子（renderRows 重入时先拆旧监听——rh
		// 本体跨 renderRows 复用，监听器不拆会随闭包泄漏并重复驱动换窗）
		let detachRowsScroll: (() => void) | null = null;

		const updateCount = (): void => {
			chip.setText(String(sel.models.length));
		};

		const renderRows = (): void => {
			detachRowsScroll?.();
			detachRowsScroll = null;
			const q = (st.search ?? "").toLowerCase();
			// 携带模型在全量清单里的原始下标：搜索过滤后拖拽重排仍按全量
			// 顺序计算插入位置。列表顺序只按原有（拖拽/目录）顺序，不做
			// "启用置顶"：开关某个模型后行位置稳定，不会跳到最上面。
			const matches = sel.models.map((m, i) => ({ m, i, keys: modelAbilityKeys(sel.name, m) }))
				.filter(({ m }) => !q || m.id.toLowerCase().includes(q));
			const counts = new Map<string, number>();
			for (const { keys } of matches) {
				for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
			}
			if (!counts.has(selectedAbility)) selectedAbility = "";
			filters.empty();
			for (const key of ["", ...Object.keys(capabilityIcons)]) {
				const count = key ? counts.get(key) : matches.length;
				if (!count) continue;
				const label = key ? abilityLabel(key) : getLang().startsWith("zh") ? "全部" : "All";
				const button = filters.createEl("button", { attr: {
					type: "button", title: label, "aria-label": label + " " + count,
					"aria-pressed": String(selectedAbility === key),
				} });
				if (key) renderAbility(button, key);
				else button.createSpan({ text: label });
				button.createSpan({ text: String(count) });
				button.addEventListener("click", () => {
					selectedAbility = key;
					rh.scrollTop = 0;
					renderRows();
					filters.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
				});
			}
			const shown = selectedAbility ? matches.filter(({ keys }) => keys.includes(selectedAbility)) : matches;
			// 保留滚动位置：empty() 的瞬间内容高度清零，浏览器会把 scrollTop
			// 钳制到 0，重建后就会“自动滚回顶部”。
			const keepScroll = rh.scrollTop;
			rh.empty();
			// 搜索零命中：卡内空态，不进分帧
			if (!shown.length) {
				const none = rh.createDiv({ cls: "semlink-mt-noresults" });
				const noneIcon = none.createDiv({ cls: "semlink-mt-empty-icon" });
				setIcon(noneIcon, "search-x");
				none.createDiv({
					cls: "semlink-mt-empty-text",
					text: t("mtSearchNone").replace("{q}", st.search ?? ""),
				});
				none.createEl("button", { cls: "semlink-btn-ghost", text: t("mtSearchClear") })
					.addEventListener("click", () => {
						searchInput.value = "";
						st.search = "";
						syncSearchUI();
						renderRows();
						searchInput.focus();
					});
				rh.scrollTop = keepScroll;
				return;
			}
			// 分帧渲染：每帧 ~60 行。超大目录（OpenRouter 470+）一次性同步构建
			// 会把渲染卡死/刷白；分帧让首屏立即可见。单行构建异常只跳过该行
			// 并打印错误，不会把整个列表刷成空白。
			const excludeCatalogId = (id: string): void => {
				if (!sel.live || !catalogEntry?.models.some(model => model.id === id)) return;
				const excluded = sel.live.excludedCatalogModels ??= [];
				if (!excluded.includes(id)) excluded.push(id);
			};
			const buildRow = (m: ChatModel, i: number): HTMLElement => {
				// 关态行挂 is-off：内容淡化（开关钮保持可读），就地翻类不重渲染
				const row = createDiv({ cls: `semlink-mt-model ${m.enabled === true ? "is-on" : "is-off"}` });
				// 点击行打开编辑弹窗（修改模型 ID/上下文，弹窗内可删除）；开关
				// 区域的点击不参与
				row.addEventListener("click", (e) => {
					if ((e.target as HTMLElement).closest(".semlink-mt-model-toggle")) return;
					new AddModelModal(plugin.app, {
						title: t("mtModelEdit"),
						initial: { id: m.id, contextWindow: m.contextWindow },
						existingIds: sel.models.filter((x) => x !== m).map((x) => x.id),
						onSubmit: (id, contextWindow) => {
							if (m.id !== id) excludeCatalogId(m.id);
							m.id = id;
							m.contextWindow = contextWindow;
							void plugin.saveSettings();
							renderRows();
						},
						onDelete: () => {
							const arr = sel.models;
							const idx = arr.indexOf(m);
							if (idx !== -1) {
								excludeCatalogId(m.id);
								arr.splice(idx, 1);
							}
							void plugin.saveSettings();
							renderRows();
							updateCount();
						},
					}).open();
				});				// 行内拖动重排（把手槽位已移除——用户拍板"移动到左边"，
				// 整行即把手）。目录预览（还没添加实例的）供应商也能拖——
				// 首次拖动时自动落一个实例（与齿轮行为一致），顺序才有
				// 地方持久化。
				{
					row.draggable = true;
					const onDragStart = (e: DragEvent): void => {
						row.addClass("is-dragging");
						e.dataTransfer?.setData("text/semlink-model", String(i));
						if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
					};
					row.addEventListener("dragstart", onDragStart);
					row.addEventListener("dragover", (e) => {
						if (!e.dataTransfer?.types.includes("text/semlink-model")) return;
						e.preventDefault();
						row.addClass("is-droptarget-row");
					});
					row.addEventListener("dragleave", () => row.removeClass("is-droptarget-row"));
					row.addEventListener("drop", (e) => {
						e.preventDefault();
						row.removeClass("is-droptarget-row");
						const from = parseInt(e.dataTransfer?.getData("text/semlink-model") ?? "-1", 10);
						if (isNaN(from) || from < 0 || from === i) return;
						if (!sel.live) {
							const created = ensureCatalogProvider(sel.name);
							if (!created) return;
							sel.live = created;
							sel.models = created.models;
						}
						const arr = sel.models;
						if (from >= arr.length || i >= arr.length) return;
						const [moved] = arr.splice(from, 1);
						arr.splice(i > from ? i - 1 : i, 0, moved);
						void plugin.saveSettings();
						renderRows();
					});
					row.addEventListener("dragend", () => {
						row.removeClass("is-dragging");
						rh.querySelectorAll(".is-droptarget-row").forEach((el) => el.removeClass("is-droptarget-row"));
					});
				}
				const logo = row.createDiv({ cls: "semlink-mt-model-logo" });
				appendProviderLogo(logo, sel.live?.icon || sel.name, "semlink-mt-logo-svg");
				const info = row.createDiv({ cls: "semlink-mt-model-info" });
				const nameEl = info.createDiv({ cls: "semlink-mt-model-name" });
				nameEl.createSpan({ cls: "semlink-mt-model-name-text", text: m.id });
				const ctx = info.createDiv({ cls: "semlink-mt-model-ctx" });
				ctx.createSpan({ cls: "semlink-mt-context-size", text: fmtCtx(m.contextWindow) });
				renderModelCapabilities(ctx, sel.name, m);
				const toggleWrap = row.createDiv({ cls: "semlink-mt-model-toggle" });
				const toggle = new ToggleComponent(toggleWrap).setValue(m.enabled === true);
				// 未配置 Key 也允许开启：先把清单勾好，填 Key 后立即可用。
				// 开关就地翻行状态类（关态淡化/开态恢复），不整列重渲染——
				// 列表顺序稳定（不做启用置顶），左栏计数经 updateCount 同步。
				toggle.onChange((v) => {
					m.enabled = v;
					void plugin.saveSettings();
					row.toggleClass("is-on", v);
					row.toggleClass("is-off", !v);
					updateCount();
				});
				return row;
			};
			let cursor = 0;
			const CHUNK = 60;
			const frag = new DocumentFragment();
			const buildChunk = (): void => {
				const end = Math.min(cursor + CHUNK, shown.length);
				for (; cursor < end; cursor++) {
					const { m, i } = shown[cursor];
					try {
						frag.appendChild(buildRow(m, i));
					} catch (e) {
						console.error("[Semlink] model row failed:", m?.id, e);
					}
				}
				rh.appendChild(frag);
				if (cursor < shown.length) {
					viewWin.requestAnimationFrame(buildChunk);
				} else {
					rh.scrollTop = keepScroll;
					// 跑马灯标记等全部行挂载完成后统一测量
					viewWin.requestAnimationFrame(() => markOverflowNames());
				}
			};
			// ── 窗口化路径（大列表）：只构建视口 ±OVERSCAN 行，滚动换窗。 ──
			// 全量 470 行的布局/绘制 + 数十个常驻跑马灯动画是滚动卡顿根因
			// （真机 A/B：OpenRouter 470 行，禁跑马灯后单帧最差 449→69ms，
			// 但均帧仍 ~27ms；窗口化把两者一起消掉）。小列表走分帧路径。
			const WINDOW_MIN = 120;
			const OVERSCAN = 12;
			const buildWindowed = (): void => {
				// 行高校准：同步渲染一小批真实行量平均高（行高随 ctx 行显隐
				// 略有差异，平均后作 spacer/换窗的统一估计，OVERSCAN 吸收误差）
				let rowH = 46;
				{
					const cal = new DocumentFragment();
					const n = Math.min(24, shown.length);
					for (let k = 0; k < n; k++) {
						try {
							cal.appendChild(buildRow(shown[k].m, shown[k].i));
						} catch { /* 校准行构建失败不致命，落回估算行高 */ }
					}
					rh.appendChild(cal);
					const els = Array.from(rh.querySelectorAll<HTMLElement>(":scope > .semlink-mt-model"));
					const sum = els.reduce((acc, el) => acc + el.offsetHeight, 0);
					if (els.length > 0 && sum > 0) rowH = Math.max(30, sum / els.length);
					rh.empty();
				}
				const total = shown.length;
				const topSpacer = rh.createDiv({ cls: "semlink-mt-rows-spacer" });
				const bottomSpacer = rh.createDiv({ cls: "semlink-mt-rows-spacer" });
				let winStart = -1;
				let winEnd = -1;
				let pendingRaf = 0;
				const renderWindow = (): void => {
					const vp = rh.clientHeight || 560;
					const first = Math.max(0, Math.floor(rh.scrollTop / rowH) - OVERSCAN);
					const end = Math.min(total, first + Math.ceil(vp / rowH) + OVERSCAN * 2);
					if (first === winStart && end === winEnd) return;
					winStart = first;
					winEnd = end;
					// 只清行元素，保留两端的 spacer
					rh.querySelectorAll(":scope > .semlink-mt-model").forEach((el) => el.remove());
					const winFrag = new DocumentFragment();
					for (let k = first; k < end; k++) {
						try {
							winFrag.appendChild(buildRow(shown[k].m, shown[k].i));
						} catch (e) {
							console.error("[Semlink] model row failed:", shown[k]?.m?.id, e);
						}
					}
					rh.insertBefore(winFrag, bottomSpacer);
					topSpacer.style.height = `${Math.round(first * rowH)}px`;
					bottomSpacer.style.height = `${Math.round((total - end) * rowH)}px`;
					// 跑马灯只标当前窗口的溢出名（行数少，测量开销可忽略）
					markOverflowNames();
				};
				renderWindow();
				rh.scrollTop = keepScroll;
				// 滚动驱动换窗：passive + rAF 合帧（一次滚动风暴只换一次窗）
				const onScroll = (): void => {
					if (pendingRaf) return;
					pendingRaf = viewWin.requestAnimationFrame(() => {
						pendingRaf = 0;
						renderWindow();
					});
				};
				rh.addEventListener("scroll", onScroll, { passive: true });
				detachRowsScroll = (): void => {
					rh.removeEventListener("scroll", onScroll);
					if (pendingRaf) viewWin.cancelAnimationFrame(pendingRaf);
				};
			};
			const markOverflowNames = (): void => {
				const names = Array.from(rh.querySelectorAll<HTMLElement>(".semlink-mt-model-name"));
				// 精确测量：插入探针 span 量文本真实宽度，与容器宽度比较。
				// 之前的 scrollWidth - clientWidth 会有误判（短名被标成溢出）。
				// 读写分离：全部插入（写）→ 统一量宽（读）→ 统一清理+标记（写），
				// 整个过程只有两次布局。
				const probes: Array<{ name: HTMLElement; probe: HTMLElement; text: string; boxW: number; textW: number }> = [];
				for (const name of names) {
					const text = name.textContent ?? "";
					if (!text) continue;
					const probe = name.createSpan({ cls: "semlink-mt-model-name-text", text });
					probes.push({ name, probe, text, boxW: name.clientWidth, textW: probe.getBoundingClientRect().width });
				}
				for (const { name, probe, text, boxW, textW } of probes) {
					probe.remove();
					if (boxW <= 0 || textW <= boxW + 2) continue;
					name.addClass("is-overflow");
					name.setText("");
					const track = name.createSpan({ cls: "semlink-mt-model-name-track" });
					track.createSpan({ cls: "semlink-mt-model-name-text", text });
					track.createSpan({ cls: "semlink-mt-model-name-text", text });
					// 恒速 60px/s；轨宽 = 文本宽 + 2ch 间隔
					name.style.setProperty("--marquee-dur", `${((textW + 16) / 60).toFixed(2)}s`);
				}
			};
			if (shown.length > WINDOW_MIN) buildWindowed();
			else buildChunk();
		};		renderRows();
		rh.scrollTop = restoreScroll ? (st.rowsScroll ?? 0) : 0;
		syncSearchUI();
		searchInput.addEventListener("input", () => {
			st.search = searchInput.value;
			syncSearchUI();
			renderRows();
		});
		searchClear.addEventListener("click", () => {
			searchInput.value = "";
			st.search = "";
			syncSearchUI();
			renderRows();
			searchInput.focus();
		});
	};
	renderConfig(true);
	list.scrollTop = st.providerScroll ?? 0;
	pushMtTrace(`restore saved=${st.providerScroll ?? 0} applied=${list.scrollTop} sh=${list.scrollHeight}`);
}
