(function (root) {
  'use strict';

  const statistics = {
    // Daegu hourly bus boardings, January–December 2025. Stop-level monthly
    // daily averages are weighted by the number of days in each month.
    hourly: [0, 0, 0, 0, 0, 1754258, 4956420, 12824830, 14866488, 11909829, 11289695, 11901096, 13073375, 12945512, 12899979, 14681254, 16807535, 16284543, 15820601, 9440992, 7765070, 7232204, 5639651, 965214],
    // 2025 mean daily city-bus boardings, Monday through Sunday, for Daegu's
    // nine districts/counties in the Ministry of Land, Infrastructure and Transport data.
    weekdays: [592503, 594776, 606699, 602303, 625538, 476084, 350504],
  };

  if (typeof module !== 'undefined') module.exports = statistics;
  else root.BusDemandStatistics = statistics;
}(globalThis));
