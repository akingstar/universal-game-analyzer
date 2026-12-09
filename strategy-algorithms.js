(function (root) {
  "use strict";

  function majority(values) {
    const counts = new Map();
    (Array.isArray(values) ? values : []).forEach(value => {
      if (value === null || value === undefined) return;
      counts.set(value, (counts.get(value) || 0) + 1);
    });
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))[0]?.[0] ?? null;
  }

  function contextCounts(sequence, order) {
    if (!Array.isArray(sequence) || order < 1 || sequence.length <= order) return new Map();
    const key = sequence.slice(-order).join("\u001f");
    const counts = new Map();
    for (let i = 0; i <= sequence.length - order - 1; i++) {
      if (sequence.slice(i, i + order).join("\u001f") === key) {
        const next = sequence[i + order];
        counts.set(next, (counts.get(next) || 0) + 1);
      }
    }
    return counts;
  }

  function markovOrder(sequence, order = 5, minMatches = 2) {
    const counts = contextCounts(sequence, Math.max(1, Math.floor(order)));
    const total = [...counts.values()].reduce((sum, value) => sum + value, 0);
    return total >= minMatches ? majority([...counts].flatMap(([value, count]) => Array(count).fill(value))) : null;
  }

  function variableOrderMarkov(sequence, maxOrder = 5, minMatches = 2) {
    for (let order = Math.min(Math.floor(maxOrder), sequence.length - 2); order >= 1; order--) {
      const counts = contextCounts(sequence, order);
      const total = [...counts.values()].reduce((sum, value) => sum + value, 0);
      if (total < minMatches) continue;
      const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
      if (ranked[0][1] / total >= 0.55) return ranked[0][0];
    }
    return majority(sequence.slice(-10));
  }

  function ppmContext(sequence, maxOrder = 5) {
    const scores = new Map();
    let escapeMass = 1;
    for (let order = Math.min(Math.floor(maxOrder), sequence.length - 2); order >= 1; order--) {
      const counts = contextCounts(sequence, order);
      const entries = [...counts.entries()];
      const total = entries.reduce((sum, item) => sum + item[1], 0);
      if (!total) continue;
      const alphabet = entries.length;
      for (const [value, count] of entries) {
        scores.set(value, (scores.get(value) || 0) + escapeMass * count / (total + alphabet));
      }
      escapeMass *= alphabet / (total + alphabet);
    }
    if (!scores.size) return majority(sequence.slice(-10));
    return [...scores.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))[0][0];
  }

  function dtwDistance(left, right, band = 2) {
    const n = left.length, m = right.length;
    const inf = Number.POSITIVE_INFINITY;
    let previous = new Array(m + 1).fill(inf);
    previous[0] = 0;
    for (let i = 1; i <= n; i++) {
      const current = new Array(m + 1).fill(inf);
      for (let j = Math.max(1, i - band); j <= Math.min(m, i + band); j++) {
        const cost = left[i - 1] === right[j - 1] ? 0 : 1;
        current[j] = cost + Math.min(previous[j], current[j - 1], previous[j - 1]);
      }
      previous = current;
    }
    return previous[m] / Math.max(1, n + m);
  }

  function dtwMatch(sequence, windowSize = 8, maxMatches = 5) {
    const size = Math.max(3, Math.floor(windowSize));
    if (!Array.isArray(sequence) || sequence.length < size + 12) return null;
    const target = sequence.slice(-size);
    const matches = [];
    for (let i = 0; i + size < sequence.length - size; i++) {
      const candidate = sequence.slice(i, i + size);
      const distance = dtwDistance(target, candidate, Math.max(1, Math.floor(size / 4)));
      if (Number.isFinite(distance) && distance <= 0.3) {
        matches.push({ distance, next: sequence[i + size] });
      }
    }
    matches.sort((a, b) => a.distance - b.distance);
    const best = matches.slice(0, maxMatches);
    if (!best.length) return null;
    const votes = new Map();
    best.forEach(match => {
      const weight = 1 / (0.05 + match.distance);
      votes.set(match.next, (votes.get(match.next) || 0) + weight);
    });
    return [...votes.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))[0][0];
  }

  function ema(values, period) {
    if (!values.length) return [];
    const alpha = 2 / (period + 1);
    const output = [values[0]];
    for (let i = 1; i < values.length; i++) output.push(alpha * values[i] + (1 - alpha) * output[i - 1]);
    return output;
  }

  function macdSignal(sequence, shortPeriod = 12, longPeriod = 26, signalPeriod = 9) {
    if (!Array.isArray(sequence) || sequence.length < longPeriod + signalPeriod + 3) return null;
    const current = sequence[sequence.length - 1];
    const binary = sequence.map(value => value === current ? 1 : 0);
    const short = ema(binary, shortPeriod);
    const long = ema(binary, longPeriod);
    const line = short.map((value, index) => value - long[index]);
    const signal = ema(line, signalPeriod);
    const histogram = line[line.length - 1] - signal[signal.length - 1];
    if (Math.abs(histogram) < 1e-6) return majority(sequence.slice(-10));
    if (histogram > 0) return current;
    return majority(sequence.filter(value => value !== current).slice(-20)) || current;
  }

  function autocorrelationLag(sequence, lag = 1) {
    if (!Array.isArray(sequence) || sequence.length < Math.max(12, lag * 3)) return null;
    const current = sequence[sequence.length - 1];
    const binary = sequence.map(value => value === current ? 1 : 0);
    const mean = binary.reduce((sum, value) => sum + value, 0) / binary.length;
    let covariance = 0, variance = 0;
    for (let i = 0; i < binary.length; i++) variance += (binary[i] - mean) ** 2;
    for (let i = lag; i < binary.length; i++) covariance += (binary[i] - mean) * (binary[i - lag] - mean);
    const correlation = variance ? covariance / variance : 0;
    if (correlation > 0.05) return current;
    if (correlation < -0.05) {
      const alternative = majority(sequence.filter(value => value !== current).slice(-20));
      return alternative == null ? current : alternative;
    }
    return majority(sequence.slice(-10));
  }

  function periodKey(period, mode) {
    const text = String(period == null ? "" : period).replace(/\D/g, "");
    if (!text) return "";
    if (mode === "lastDigit") return text.slice(-1);
    if (mode === "parity" || mode === "mod2") return String(BigInt(text) % 2n);
    if (mode === "mod3") return String(BigInt(text) % 3n);
    if (mode === "mod5") return String(BigInt(text) % 5n);
    let sum = 0;
    for (const digit of text) sum += Number(digit);
    return mode === "digitSumExact" ? String(sum) : String(sum % 10);
  }

  function periodCycle(sequence, periods, targetPeriod, mode) {
    if (!Array.isArray(sequence) || !Array.isArray(periods) || !targetPeriod) return null;
    const target = periodKey(targetPeriod, mode);
    if (!target) return null;
    const matches = [];
    const length = Math.min(sequence.length, periods.length);
    for (let i = 0; i < length; i++) {
      if (periodKey(periods[i], mode) === target) matches.push(sequence[i]);
    }
    return matches.length >= 2 ? majority(matches) : null;
  }

  function binaryFeatures(sequence, index) {
    if (index < 10) return null;
    const bit = offset => sequence[index - offset] ? 1 : 0;
    const runValue = sequence[index - 1];
    let run = 0;
    for (let i = index - 1; i >= 0 && sequence[i] === runValue; i--) run++;
    const last10 = sequence.slice(index - 10, index);
    const mean10 = last10.reduce((sum, value) => sum + value, 0) / last10.length;
    let flips = 0;
    for (let i = 1; i < last10.length; i++) if (last10[i] !== last10[i - 1]) flips++;
    return [bit(1), bit(2), bit(3), Math.min(1, run / 5), mean10, flips / 9];
  }

  function sigmoid(value) {
    const z = Math.max(-12, Math.min(12, value));
    return 1 / (1 + Math.exp(-z));
  }

  function naiveBayesProbability(sequence, index) {
    const start = Math.max(10, index - 180);
    const samples = [];
    for (let t = start; t < index; t++) {
      const features = binaryFeatures(sequence, t);
      if (features) samples.push({ features: features.map((v, i) => i < 4 ? String(Math.round(v * 4)) : String(Math.round(v * 5))), target: sequence[t] ? 1 : 0 });
    }
    const current = binaryFeatures(sequence, index);
    if (!current || samples.length < 20) return 0.5;
    const currentBins = current.map((v, i) => i < 4 ? String(Math.round(v * 4)) : String(Math.round(v * 5)));
    const classCounts = [0, 0], featureCounts = [[], []];
    for (let c = 0; c < 2; c++) featureCounts[c] = Array.from({ length: current.length }, () => new Map());
    samples.forEach(sample => {
      const c = sample.target;
      classCounts[c]++;
      sample.features.forEach((value, i) => featureCounts[c][i].set(value, (featureCounts[c][i].get(value) || 0) + 1));
    });
    const logScores = [0, 1].map(c => {
      let score = Math.log((classCounts[c] + 1) / (samples.length + 2));
      currentBins.forEach((value, i) => {
        const count = featureCounts[c][i].get(value) || 0;
        const bins = i < 3 ? 2 : i === 3 ? 5 : 6;
        score += Math.log((count + 1) / (classCounts[c] + bins));
      });
      return score;
    });
    return sigmoid(logScores[1] - logScores[0]);
  }

  function decisionStumpProbability(sequence, index) {
    const start = Math.max(10, index - 180);
    const samples = [];
    for (let t = start; t < index; t++) {
      const features = binaryFeatures(sequence, t);
      if (features) samples.push({ features, target: sequence[t] ? 1 : 0 });
    }
    const current = binaryFeatures(sequence, index);
    if (!current || samples.length < 20) return 0.5;
    let best = null;
    for (let f = 0; f < current.length; f++) {
      const thresholds = [...new Set(samples.map(sample => sample.features[f]))].sort((a, b) => a - b);
      for (const threshold of thresholds) {
        const left = samples.filter(sample => sample.features[f] <= threshold);
        const right = samples.filter(sample => sample.features[f] > threshold);
        if (!left.length || !right.length) continue;
        const gini = group => {
          const positives = group.reduce((sum, sample) => sum + sample.target, 0);
          const p = positives / group.length;
          return 1 - p * p - (1 - p) * (1 - p);
        };
        const impurity = (left.length * gini(left) + right.length * gini(right)) / samples.length;
        if (!best || impurity < best.impurity) best = { feature: f, threshold, impurity };
      }
    }
    if (!best) return 0.5;
    const branch = current[best.feature] <= best.threshold
      ? samples.filter(sample => sample.features[best.feature] <= best.threshold)
      : samples.filter(sample => sample.features[best.feature] > best.threshold);
    const positives = branch.reduce((sum, sample) => sum + sample.target, 0);
    return (positives + 1) / (branch.length + 2);
  }

  function onlinePerceptronProbability(sequence, index) {
    const start = Math.max(10, index - 180);
    const weights = new Array(6).fill(0);
    let bias = 0;
    const learningRate = 0.035, l2 = 0.01;
    for (let t = start; t < index; t++) {
      const features = binaryFeatures(sequence, t);
      if (!features) continue;
      const margin = bias + weights.reduce((sum, weight, i) => sum + weight * features[i], 0);
      const predictedClass = margin >= 0 ? 1 : 0;
      const error = (sequence[t] ? 1 : 0) - predictedClass;
      if (error !== 0) {
        bias += learningRate * error;
        for (let i = 0; i < weights.length; i++) weights[i] += learningRate * error * features[i];
      }
      for (let i = 0; i < weights.length; i++) weights[i] *= (1 - l2 * learningRate);
    }
    const current = binaryFeatures(sequence, index);
    if (!current) return 0.5;
    const margin = bias + weights.reduce((sum, weight, i) => sum + weight * current[i], 0);
    return sigmoid(4 * margin);
  }

  function baseStackFeatures(sequence, index) {
    const prefix = sequence.slice(Math.max(0, index - 120), index);
    const average = windowSize => {
      const values = prefix.slice(-windowSize);
      return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0.5;
    };
    const markov = order => {
      const counts = contextCounts(prefix, order);
      const total = [...counts.values()].reduce((sum, value) => sum + value, 0);
      const ones = counts.get(1) || 0;
      return (ones + 1) / (total + 2);
    };
    const last = prefix[prefix.length - 1] ? 1 : 0;
    return [average(120), average(10), average(30), markov(1), markov(2), last, average(5)];
  }

  function stackingProbability(sequence, index) {
    const start = Math.max(35, index - 50);
    if (index - start < 20) return 0.5;
    const weights = new Array(7).fill(0);
    let bias = 0;
    const learningRate = 0.045, l2 = 0.02;
    for (let t = start; t < index; t++) {
      const features = baseStackFeatures(sequence, t);
      const prediction = sigmoid(bias + weights.reduce((sum, weight, i) => sum + weight * features[i], 0));
      const error = (sequence[t] ? 1 : 0) - prediction;
      bias += learningRate * error;
      for (let i = 0; i < weights.length; i++) weights[i] += learningRate * (error * features[i] - l2 * weights[i]);
    }
    const current = baseStackFeatures(sequence, index);
    return sigmoid(bias + weights.reduce((sum, weight, i) => sum + weight * current[i], 0));
  }

  root.WingoStrategyAlgorithms = {
    markovOrder, variableOrderMarkov, ppmContext, dtwMatch,
    macdSignal, autocorrelationLag, periodCycle,
    naiveBayesProbability, decisionStumpProbability,
    onlinePerceptronProbability, stackingProbability
  };
})(typeof window !== "undefined" ? window : globalThis);
