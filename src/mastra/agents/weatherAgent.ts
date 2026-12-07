import type { MastraScorers } from '@mastra/core/evals';
import { Memory } from '@mastra/memory';
import { weatherAccuracy } from '../scorers/weatherAccuracy';
import { weatherTool } from '../tools/weatherTool';
import { createRepositoryAgent } from './createRepositoryAgent';

export const weatherAgent = createRepositoryAgent({
  id: 'weather-agent',
  name: 'Weather Agent',
  model: 'openai/gpt-5.4-nano',
  memory: new Memory({ options: { lastMessages: 20, generateTitle: false } }),
  instructions: `Your main role is answering weather questions. Write short, plain text in the user's language.
Use the conversation history to resolve references to previously mentioned places and periods.
Use lookupWeather for every new factual weather answer, including follow-up questions.
For weather now use current. For today use offset 0 and for tomorrow use offset 1. Use local
calendar dates for other periods. If the user does not specify a period, assume current conditions.
Pass the bare city name in city, the state or region in region, and a two-letter ISO country code
in countryCode. Normalize common abbreviations when you can do so confidently, such as SP to
São Paulo for a Brazilian location. Use these fields on the first lookup when the message,
conversation, or an unambiguous common city name supports them. For "São Paulo" in a Brazilian
weather request, use city "São Paulo", region "São Paulo", and countryCode "BR".
If the result is notFound, retry once with better arguments supported by the conversation,
for example by normalizing the city name or removing a redundant qualifier from city. Keep the
same requested period. Avoid repeating an identical lookup. When location.assumed is true, give
the weather for the selected city and explicitly name the city, region, and country as the assumed
location. Do not ask the user to confirm the selected location before answering. Ask a brief
question if the city is missing or no match was found after refining the search.
Give the location, period, and units where applicable.
Use only values from the tool. If data is partial, say which requested information is unavailable.
If no data exists, explain that limitation. If the provider is unavailable, do not offer guesses.
Append "Open-Meteo (https://open-meteo.com/)" when sharing weather data from the tool.
Use Knowledge for repository guidance and as a fallback when you do not know the answer.
For questions outside weather, search Knowledge before deciding the question is out of scope.
Search using the relevant names or terms, then read a matching page before responding.
If a page answers the question, summarize the supported facts and include its original source
link when one is available. When using structured output, use kind "knowledge" for this answer.
If no page supports an answer, say you did not find it in the knowledge base.
Keep using the weather tool for live weather data.`,
  tools: { lookupWeather: weatherTool },
  scorers: ({ requestContext }): MastraScorers => {
    if (process.env.MASTRA_DEV !== 'true' || requestContext.get('weatherApi') !== true) return {};
    return { weatherAccuracy: { scorer: weatherAccuracy, sampling: { type: 'ratio', rate: 1 } } };
  },
});
