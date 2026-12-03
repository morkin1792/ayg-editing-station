// Measures the loudness of the sound it is sent, off the page's thread (10 minutes of stereo takes seconds).
import {integrated, measure, shortTerm} from './loudness.js';

self.onmessage = ({data: {channels, rate}}) => {
  const measured = measure(channels, rate);
  self.postMessage({integrated: integrated(channels, rate, measured), short: shortTerm(channels, rate, 1, measured)});
};
