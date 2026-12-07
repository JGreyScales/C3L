using GradebookAPI.DataTransferObjects;
using GradebookAPI.Services;
using GradebookAPI.Services.Interfaces;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;

namespace GradebookAPI.Pages.Instructor
{
    public class EditAssessmentModel : PageModel
    {
        private readonly IAssessmentService _assessmentService;
        private readonly ICourseService _courseService;

        [BindProperty(SupportsGet = true)]
        public Guid Id { get; set; }

        [BindProperty(SupportsGet = true)]
        public string CourseId { get; set; } = string.Empty;

        [BindProperty]
        public UpdateAssessmentRequest Input { get; set; } = new();

        public EditAssessmentModel(
            IAssessmentService assessmentService,
            ICourseService courseService)
        {
            _assessmentService = assessmentService;
            _courseService = courseService;
        }

        private async Task<bool> IsCourseAvailableAsync()
        {
            try
            {
                var courses = await _courseService.GetCoursesAsync();

                return courses.Any(course =>
                    course.Id == CourseId && !course.Archived);
            }
            catch (HttpRequestException)
            {
                return false;
            }
            catch (System.Text.Json.JsonException)
            {
                return false;
            }
            catch (InvalidOperationException)
            {
                return false;
            }
            catch (TaskCanceledException)
            {
                return false;
            }
        }

        public async Task<IActionResult> OnGetAsync()
        {
            if (!await IsCourseAvailableAsync())
                return BadRequest("The selected course is unavailable.");

            try
            {
                var assessment = await _assessmentService
                    .GetByIdAsync(Id);

                if (assessment.CourseId != CourseId)
                    return NotFound();

                Input = new UpdateAssessmentRequest
                {
                    Title = assessment.Title,
                    Category = assessment.Category,
                    MaxScore = assessment.MaxScore,
                    WeightPercentage = assessment.WeightPercentage,
                    DueDate = assessment.DueDate
                };

                return Page();
            }
            catch (AssessmentException ex)
            {
                if (ex.Error == AssessmentError.NotFound)
                    return NotFound();

                return BadRequest(ex.Message);
            }
        }

        public async Task<IActionResult> OnPostAsync()
        {
            if (!await IsCourseAvailableAsync())
                return BadRequest("The selected course is unavailable.");

            try
            {
                var assessment = await _assessmentService
                    .GetByIdAsync(Id);

                if (assessment.CourseId != CourseId)
                    return NotFound();

                if (!ModelState.IsValid)
                    return Page();

                await _assessmentService.UpdateAsync(Id, Input);

                return RedirectToPage(
                    "/Instructor/Instructor",
                    new { CourseId });
            }
            catch (AssessmentException ex)
            {
                if (ex.Error == AssessmentError.NotFound)
                    return NotFound();

                ModelState.AddModelError(
                    string.Empty,
                    ex.Message);

                return Page();
            }
        }
    }
}