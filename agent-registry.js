(function (root) {
  "use strict";

  // Registry only: algorithms are implemented incrementally in agent-worker.js.
  // Existing strategy engines remain the source of reusable model primitives.
  const MARKETS = Object.freeze(["BIG_SMALL", "NUMBER", "COLOUR"]);
  const TIMEFRAMES = Object.freeze(["30s", "1m"]);
  const AGENTS = Object.freeze([
    { id:"frequency", name:"Frequency Agent", methods:["frequency","weighted-recency","bayesian","beta-posterior"], reuse:["existing frequency/recency strategy families"] },
    { id:"markov", name:"Markov Agent", methods:["markov-1..5","n-gram","ppm","transition-matrix"], reuse:["WingoStrategyAlgorithms.markovOrder","variableOrderMarkov","ppmContext"] },
    { id:"pattern-echo", name:"Pattern Echo Agent", methods:["exact-fuzzy-pattern-n3..8","old-new-label"], reuse:["WingoPatternMatch.analyze","DTW strategy family"] },
    { id:"streak", name:"Streak Agent", methods:["continuation","reversal","run-length","alternation","staircase","mirror"], reuse:["existing streak/sequence strategies"] },
    { id:"indicator", name:"Indicator Agent", methods:["rsi","ema","sma","dema","macd","bollinger","fibonacci","momentum"], reuse:["WingoStrategyAlgorithms.macdSignal"] },
    { id:"regime", name:"Regime Agent", methods:["hurst","entropy","kalman","volatility","cusum","chi-square","z-score","mann-kendall","runs","autocorrelation"], reuse:["WingoStrategyAlgorithms.autocorrelationLag"] },
    { id:"gap", name:"Gap Agent", methods:["number-gap","colour-gap","hot-cold","due"], reuse:["existing frequency/gap strategy families"] },
    { id:"ml", name:"ML Agent", methods:["logistic-regression","naive-bayes","decision-stump","online-perceptron"], reuse:["WingoStrategyAlgorithms.naiveBayesProbability","decisionStumpProbability","onlinePerceptronProbability"] },
    { id:"period-math", name:"Period-Math Agent", methods:["digit-sum","last-digit","odd-even","modulo"], reuse:["periodCycle primitives where applicable"] },
    { id:"master", name:"Master Agent (Judge)", methods:["out-of-sample-weighted-vote","wilson-gated","no-edge"], reuse:["new judge; never trains on current/future outcomes"] }
  ]);

  function getAgent(id) { return AGENTS.find(agent => agent.id === id) || null; }
  function validScope(market, timeframe) {
    return MARKETS.includes(market) && TIMEFRAMES.includes(timeframe);
  }
  root.WingoAgentRegistry = Object.freeze({ MARKETS, TIMEFRAMES, AGENTS, getAgent, validScope });
})(typeof window !== "undefined" ? window : globalThis);
