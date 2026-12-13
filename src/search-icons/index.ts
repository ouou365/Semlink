import type { SearchProvider } from "../web-search";
import brave from "./brave.svg";
import deepseek from "./deepseek.svg";
import exa from "./exa.svg";
import perplexity from "./perplexity.svg";
import serpapi from "./serpapi.svg";
import tavily from "./tavily.svg";
import you from "./you.png";

const svg = (source: string) => "data:image/svg+xml," + encodeURIComponent(source);
export const searchIcons: Record<SearchProvider, string> = {
	Tavily: svg(tavily),
	Perplexity: svg(perplexity),
	"Brave Search": svg(brave),
	Exa: svg(exa),
	SerpApi: svg(serpapi),
	"You.com": you,
	DeepSeek: svg(deepseek),
};
