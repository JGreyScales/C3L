using GradebookAPI.DataTransferObjects;
using GradebookAPI.Models;
using GradebookAPI.Services;
using GradebookAPI.Services.Interfaces;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;

namespace GradebookAPI.Pages.Instructor
{
    public class InstructorModel : PageModel
    {
        private readonly ICourseService _courseService;
        private readonly IAssessmentService _assessmentService;

        public List<CourseDto> Courses { get; private set; } = new();
        public List<Assessment> Assessments { get; private set; } = new();
        public string? ErrorMessage { get; private set; }

        [BindProperty(SupportsGet = true)]
        public string? CourseId { get; set; }

        public CreateAssessmentRequest NewAssessment { get; set; } = new()
        {
            Category = AssessmentCategory.Undefined
        };

        public InstructorModel(
            ICourseService courseService,
            IAssessmentService assessmentService)
        {
            _courseService = courseService;
            _assessmentService = assessmentService;
        }

        public async Task OnGetAsync()
        {
            try
            {
                var courses = await _courseService.GetCoursesAsync();

                Courses = courses
                    .Where(course => !course.Archived)
                    .ToList();
            }
            catch (HttpRequestException)
            {
                ErrorMessage = "Unable to retrieve courses.";
            }
            catch (System.Text.Json.JsonException)
            {
                ErrorMessage = "Unable to read course data.";
            }
            catch (InvalidOperationException)
            {
                ErrorMessage = "Course service is unavailable.";
            }
            catch (TaskCanceledException)
            {
                ErrorMessage = "The course service request timed out.";
            }

            if (ErrorMessage != null)
            {
                CourseId = null;
                return;
            }

            // No course has been selected.
            if (string.IsNullOrWhiteSpace(CourseId))
                return;

            // Verify that the selected course exists and is active.
            if (!Courses.Any(course => course.Id == CourseId))
            {
                ErrorMessage = "The selected course is unavailable.";
                CourseId = null;
                return;
            }

            // Retrieve assessments belonging to the selected course.
            Assessments = await _assessmentService
                .GetByCourseIdAsync(CourseId);
        }

        public async Task<IActionResult> OnPostCreateAssessmentAsync(
            CreateAssessmentRequest newAssessment)
        {
            NewAssessment = newAssessment;
            CourseId = NewAssessment.CourseId;

            await OnGetAsync();

            if (ErrorMessage != null ||
                string.IsNullOrWhiteSpace(CourseId))
            {
                ModelState.AddModelError(
                    string.Empty,
                    "A valid course must be selected.");

                return Page();
            }

            if (!ModelState.IsValid)
                return Page();

            try
            {
                await _assessmentService.CreateAsync(NewAssessment);

                return RedirectToPage(new { CourseId });
            }
            catch (AssessmentException ex)
            {
                ModelState.AddModelError(
                    string.Empty,
                    ex.Message);

                return Page();
            }
        }

        public async Task<IActionResult> OnPostDeleteAssessmentAsync(
            Guid assessmentId)
        {
            await OnGetAsync();

            if (ErrorMessage != null ||
                string.IsNullOrWhiteSpace(CourseId))
            {
                return Page();
            }

            // Verify that the assessment belongs to the selected course.
            if (!Assessments.Any(a => a.Id == assessmentId))
            {
                ErrorMessage = "Assessment not found in the selected course.";
                return Page();
            }

            try
            {
                await _assessmentService.DeleteAsync(assessmentId);

                return RedirectToPage(new { CourseId });
            }
            catch (AssessmentException ex)
            {
                ErrorMessage = ex.Message;

                return Page();
            }
        }
    }
}