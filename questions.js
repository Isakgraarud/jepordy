/*
 * questions.js
 * ------------
 * Reads the questions file (for example placeholderQuestions.json), checks
 * that it is filled in correctly, and returns a clean copy for the game.
 *
 * If something is wrong, it throws an Error with a message that explains
 * exactly what to fix (which category, which question, which line).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/**
 * Turn a character position in a text into "line X, column Y".
 * Used to point at JSON syntax errors.
 */
function lineAndColumn(text, position) {
  const before = text.slice(0, position);
  const line = before.split('\n').length;
  const column = position - before.lastIndexOf('\n');
  return { line, column };
}

/** Small helper: is this a non-empty piece of text? */
function isText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Load and validate the questions file.
 * @param {string} file  File name, relative to the project folder.
 * @returns {{title, dailyDoubles, jackpots, categories, final, fingerprint, file}}
 */
function loadQuestions(file) {
  const fullPath = path.resolve(__dirname, file);

  // 1. Read the file.
  let text;
  try {
    text = fs.readFileSync(fullPath, 'utf8');
  } catch (err) {
    throw new Error(
      `Could not read the questions file "${file}".\n` +
      `Check that the file exists in the project folder and that "questionsFile" in config.json is spelled correctly.\n` +
      `(${err.message})`
    );
  }

  // 2. Parse the JSON. Syntax errors get a line number.
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    let where = '';
    const match = /position (\d+)/.exec(err.message);
    if (match && !/line \d+/.test(err.message)) {
      const { line, column } = lineAndColumn(text, Number(match[1]));
      where = ` (around line ${line}, column ${column})`;
    }
    throw new Error(
      `The questions file "${file}" is not valid JSON${where}:\n  ${err.message}\n` +
      `Common causes: a missing comma between two items, an extra comma after the last item, ` +
      `or a missing quote ("). Tip: paste the file into https://jsonlint.com to find the problem.`
    );
  }

  // 3. Check the content and collect every problem at once.
  const problems = [];

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`The questions file "${file}" must contain one { ... } object at the top level.`);
  }

  const title = isText(data.title) ? data.title.trim() : 'Julebord Quiz';

  if (!Array.isArray(data.categories) || data.categories.length === 0) {
    problems.push('"categories" must be a list [ ... ] with at least one category.');
  }

  const categories = [];
  (Array.isArray(data.categories) ? data.categories : []).forEach((cat, c) => {
    const label = `Category ${c + 1}${cat && isText(cat.name) ? ` ("${cat.name}")` : ''}`;
    if (!cat || typeof cat !== 'object') {
      problems.push(`${label} is not a { ... } object.`);
      return;
    }
    if (!isText(cat.name)) problems.push(`${label} is missing a "name".`);
    if (!Array.isArray(cat.questions) || cat.questions.length === 0) {
      problems.push(`${label} needs a "questions" list with at least one question.`);
      return;
    }
    const questions = [];
    cat.questions.forEach((q, r) => {
      const qLabel = `${label}, question ${r + 1}`;
      if (!q || typeof q !== 'object') {
        problems.push(`${qLabel} is not a { ... } object.`);
        return;
      }
      const value = Number(q.value);
      if (!Number.isFinite(value) || value <= 0 || !Number.isInteger(value)) {
        problems.push(`${qLabel}: "value" must be a whole positive number, like 100.`);
      }
      if (!isText(q.question)) problems.push(`${qLabel} is missing the "question" text.`);
      if (!isText(q.answer)) problems.push(`${qLabel} is missing the "answer" text.`);
      questions.push({
        value,
        question: String(q.question || '').trim(),
        answer: String(q.answer || '').trim(),
      });
    });
    categories.push({ name: String(cat.name || '').trim(), questions });
  });

  // The Final Round is optional. If it is there, it must be complete.
  let final = null;
  if (data.final !== undefined && data.final !== null) {
    const f = data.final;
    if (!isText(f.category)) problems.push('"final" is missing a "category".');
    if (!isText(f.question)) problems.push('"final" is missing the "question" text.');
    if (!isText(f.answer)) problems.push('"final" is missing the "answer" text.');
    final = {
      category: String(f.category || '').trim(),
      question: String(f.question || '').trim(),
      answer: String(f.answer || '').trim(),
    };
  }

  // Number of hidden Daily Double squares (default 1).
  let dailyDoubles = data.dailyDoubles === undefined ? 1 : Number(data.dailyDoubles);
  if (!Number.isInteger(dailyDoubles) || dailyDoubles < 0) {
    problems.push('"dailyDoubles" must be a whole number like 0, 1 or 2.');
    dailyDoubles = 0;
  }

  // Number of hidden Jackpot squares (default 1).
  let jackpots = data.jackpots === undefined ? 1 : Number(data.jackpots);
  if (!Number.isInteger(jackpots) || jackpots < 0) {
    problems.push('"jackpots" must be a whole number like 0, 1 or 2.');
    jackpots = 0;
  }

  if (problems.length > 0) {
    throw new Error(
      `The questions file "${file}" has ${problems.length} problem(s):\n` +
      problems.map((p) => `  - ${p}`).join('\n')
    );
  }

  // A "fingerprint" of the board. If the questions change, the fingerprint
  // changes, and the game knows that the saved board no longer matches.
  const fingerprint = crypto
    .createHash('sha1')
    .update(JSON.stringify({ categories, final }))
    .digest('hex');

  return { title, dailyDoubles, jackpots, categories, final, fingerprint, file };
}

module.exports = { loadQuestions };
